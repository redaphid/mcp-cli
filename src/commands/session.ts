/**
 * `session <server>`: one MCP connection held open and driven by JSON lines.
 *
 * Every other command opens a connection, makes one request and exits, so state that lives
 * on a connection (a session's identity, its subscriptions, notifications that arrive
 * between requests) is out of reach of a shell script. `session` keeps one connection for
 * as long as stdin stays open: each line read is one operation, each line written is a
 * reply (matched by `id`) or an event. That is enough to script an end-to-end test of a
 * server's subscriptions from any language, with nothing but this CLI.
 *
 * In (one JSON object per line):
 *   {"id":1,"op":"call","tool":"echo","args":{...}}
 *   {"id":2,"op":"read","uri":"note://one"}
 *   {"id":3,"op":"list","what":"tools|resources|templates|prompts|skills","cursor":"..."}
 *   {"id":4,"op":"subscribe","uri":"note://one"}      resources/subscribe, or a listen of one URI
 *   {"id":5,"op":"unsubscribe","uri":"note://one"}
 *   {"id":6,"op":"listen","filter":{"resourcesListChanged":true}}   2026-07-28 only
 *   {"id":7,"op":"unlisten","listen":6}
 *   {"id":8,"op":"close"}
 * Out:
 *   {"event":"ready","server":"fx","protocolVersion":"...","era":"legacy","capabilities":{...}}
 *   {"id":1,"ok":true,"result":{...}}  |  {"id":1,"ok":false,"error":{"message":"...","code":-32601}}
 *   {"event":"notification","time":"...","method":"notifications/resources/updated","params":{...}}
 *   {"event":"closed","reason":"..."}
 *
 * Operations run concurrently (a slow tool call does not hold up the next line), so replies
 * can arrive out of order: match them by `id`. stdin closing, or a `close` op, unsubscribes
 * what is still open, closes the connection and exits 0. Always a direct connection, never
 * the daemon: notifications must reach this process.
 */

import type { Client } from '@modelcontextprotocol/client';

import { connectToServer, safeClose } from '../client.js';
import { getServerSourcePath } from '../config.js';
import { ErrorCode } from '../errors.js';
import { type Era, eraOf } from '../primitives.js';
import { listSkills } from '../skills.js';
import {
  type CommandOptions,
  describeError,
  exitWith,
  getServerConfigOrExit,
  loadConfigOrExit,
} from './shared.js';

/** Notifications a session reports by name; anything else reaches the fallback handler */
const REPORTED = [
  'notifications/resources/updated',
  'notifications/resources/list_changed',
  'notifications/tools/list_changed',
  'notifications/prompts/list_changed',
  'notifications/message',
] as const;

type Id = string | number | null;

interface Op {
  id?: Id;
  op?: unknown;
  [key: string]: unknown;
}

/** A failed op: the message, and the JSON-RPC code when the server sent one */
class OpError extends Error {
  constructor(
    message: string,
    readonly code?: number
  ) {
    super(message);
  }
}

interface Subscription {
  close: () => Promise<void>;
}

function write(line: Record<string, unknown>): void {
  process.stdout.write(`${JSON.stringify(line)}\n`);
}

function stringField(op: Op, name: string): string {
  const value = op[name];
  if (typeof value !== 'string' || value === '') {
    throw new OpError(`"${String(op.op)}" needs a string "${name}"`);
  }
  return value;
}

/** What one session holds: the client, its era and what it is subscribed to */
class Session {
  /** URI -> how to stop hearing it (legacy: unsubscribe; modern: close its listen) */
  private readonly subscriptions = new Map<string, Subscription>();
  /** listen op id -> its stream (2026-07-28) */
  private readonly listens = new Map<string, Subscription>();

  constructor(
    private readonly client: Client,
    readonly era: Era
  ) {}

  async run(op: Op): Promise<unknown> {
    switch (op.op) {
      case 'call':
        return this.client.callTool({
          name: stringField(op, 'tool'),
          arguments: (op.args ?? {}) as Record<string, unknown>,
        });
      case 'read':
        return this.client.readResource({ uri: stringField(op, 'uri') });
      case 'list':
        return this.list(op);
      case 'subscribe':
        return this.subscribe(stringField(op, 'uri'));
      case 'unsubscribe':
        return this.unsubscribe(stringField(op, 'uri'));
      case 'listen':
        return this.listen(op);
      case 'unlisten': {
        const key = String(op.listen);
        const stream = this.listens.get(key);
        if (!stream) throw new OpError(`no open listen ${key}`);
        this.listens.delete(key);
        await stream.close();
        return {};
      }
      default:
        throw new OpError(
          `unknown op ${JSON.stringify(op.op)}: use call, read, list, subscribe, unsubscribe, listen, unlisten or close`
        );
    }
  }

  private list(op: Op): Promise<unknown> {
    const cursor = typeof op.cursor === 'string' ? { cursor: op.cursor } : undefined;
    switch (op.what) {
      case 'tools':
        return this.client.listTools(cursor);
      case 'resources':
        return this.client.listResources(cursor);
      case 'templates':
        return this.client.listResourceTemplates(cursor);
      case 'prompts':
        return this.client.listPrompts(cursor);
      case 'skills':
        // Every page at once, as `skill ls` does: { supported, skills, invalid }
        return listSkills(this.client);
      default:
        throw new OpError('"list" needs "what": tools, resources, templates, prompts or skills');
    }
  }

  /**
   * Legacy: resources/subscribe. Modern (2026-07-28 removed it): one subscriptions/listen per
   * URI, so each can be dropped alone. The reply says whether the server honored the URI: a
   * modern server may acknowledge a filter without it, and then it will never notify.
   */
  private async subscribe(uri: string): Promise<unknown> {
    if (this.subscriptions.has(uri)) return { uri, honored: true, already: true };
    if (this.era === 'legacy') {
      await this.client.subscribeResource({ uri });
      this.subscriptions.set(uri, {
        close: async () => {
          await this.client.unsubscribeResource({ uri });
        },
      });
      return { uri, honored: true };
    }
    const stream = await this.client.listen({ resourceSubscriptions: [uri] });
    const honored = (stream.honoredFilter.resourceSubscriptions ?? []).includes(uri);
    if (!honored) {
      await stream.close();
      return { uri, honored: false, filter: stream.honoredFilter };
    }
    this.subscriptions.set(uri, { close: () => stream.close() });
    return { uri, honored: true };
  }

  private async unsubscribe(uri: string): Promise<unknown> {
    const subscription = this.subscriptions.get(uri);
    this.subscriptions.delete(uri);
    if (subscription) await subscription.close();
    // Unsubscribing from something never subscribed asks the server anyway (legacy), so a
    // test can check that the server takes it calmly
    else if (this.era === 'legacy') await this.client.unsubscribeResource({ uri });
    return { uri };
  }

  private async listen(op: Op): Promise<unknown> {
    if (this.era === 'legacy') {
      throw new OpError(
        '"listen" is subscriptions/listen (2026-07-28); this connection is legacy: set MCP_PROTOCOL=auto, or use "subscribe"'
      );
    }
    if (op.id === undefined || op.id === null)
      throw new OpError('"listen" needs an "id" to name it');
    const filter = (op.filter ?? {}) as Parameters<Client['listen']>[0];
    const stream = await this.client.listen(filter);
    this.listens.set(String(op.id), { close: () => stream.close() });
    void stream.closed.then((how) => {
      if (how !== 'local' && this.listens.delete(String(op.id))) {
        write({ event: 'listen-closed', listen: op.id, how });
      }
    });
    return { listen: op.id, honoredFilter: stream.honoredFilter };
  }

  /** Stop hearing everything: unsubscribe (legacy) or close each listen (modern) */
  async release(): Promise<void> {
    const all = [...this.subscriptions.values(), ...this.listens.values()];
    this.subscriptions.clear();
    this.listens.clear();
    await Promise.allSettled(all.map((s) => s.close()));
  }
}

function errorOf(error: unknown): { message: string; code?: number } {
  const code = (error as { code?: unknown })?.code;
  return {
    message: describeError(error),
    ...(typeof code === 'number' && { code }),
  };
}

export async function sessionCommand(serverName: string, options: CommandOptions): Promise<void> {
  const config = await loadConfigOrExit(options.configPath);
  const serverConfig = getServerConfigOrExit(config, serverName);

  let client: Client;
  let close: () => Promise<void>;
  try {
    ({ client, close } = await connectToServer(
      serverName,
      serverConfig,
      getServerSourcePath(config, serverName)
    ));
  } catch (error) {
    return exitWith({
      code: ErrorCode.NETWORK_ERROR,
      type: 'SERVER_CONNECTION_FAILED',
      message: `Failed to connect to server "${serverName}"`,
      details: describeError(error),
    });
  }

  const notified = (notification: { method: string; params?: unknown }) => {
    write({
      event: 'notification',
      time: new Date().toISOString(),
      method: notification.method,
      params: notification.params ?? {},
    });
  };
  for (const method of REPORTED) {
    client.setNotificationHandler(method, (notification) => notified(notification));
  }
  client.fallbackNotificationHandler = async (notification) => notified(notification);

  const protocolVersion = client.getNegotiatedProtocolVersion();
  const session = new Session(client, eraOf(protocolVersion));
  write({
    event: 'ready',
    server: serverName,
    protocolVersion,
    era: session.era,
    capabilities: client.getServerCapabilities() ?? {},
  });

  let finishing = false;
  const finish = async (code: number, reason?: string) => {
    if (finishing) return;
    finishing = true;
    await session.release();
    await safeClose(close);
    if (reason) write({ event: 'closed', reason });
    process.exit(code);
  };
  // oxlint-disable-next-line unicorn/prefer-add-event-listener -- the SDK exposes only this callback
  client.onclose = () => void finish(ErrorCode.NETWORK_ERROR, 'the connection closed');
  process.removeAllListeners('SIGINT');
  process.removeAllListeners('SIGTERM');
  process.once('SIGINT', () => void finish(0));
  process.once('SIGTERM', () => void finish(0));

  const inFlight = new Set<Promise<void>>();
  const handle = (line: string) => {
    let op: Op;
    try {
      op = JSON.parse(line) as Op;
      if (typeof op !== 'object' || op === null || Array.isArray(op))
        throw new Error('not an object');
    } catch {
      write({
        id: null,
        ok: false,
        error: { message: `not a JSON object: ${line.slice(0, 200)}` },
      });
      return;
    }
    const id = op.id ?? null;
    if (op.op === 'close') {
      write({ id, ok: true, result: {} });
      void finish(0);
      return;
    }
    const work = session
      .run(op)
      .then(
        (result) => write({ id, ok: true, result }),
        (error) => write({ id, ok: false, error: errorOf(error) })
      )
      .finally(() => inFlight.delete(work));
    inFlight.add(work);
  };

  let buffered = '';
  for await (const chunk of process.stdin) {
    buffered += String(chunk);
    const lines = buffered.split('\n');
    buffered = lines.pop() ?? '';
    for (const line of lines) if (line.trim()) handle(line);
    if (finishing) return;
  }
  if (buffered.trim()) handle(buffered);
  // stdin ended: let what was asked finish, then leave cleanly
  await Promise.allSettled(inFlight);
  await finish(0);
}

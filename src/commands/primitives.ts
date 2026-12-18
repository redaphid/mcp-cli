/**
 * Docker-style commands for MCP server primitives beyond tools:
 * `resource ls|template ls|watch`, `prompt ls|get`, `complete`, `log` and `ping`.
 *
 * Each request is gated on the capability the server advertised in `initialize`; when it
 * is missing the command says so and sends nothing (MCP 2025-11-25, lifecycle: both
 * parties must only use capabilities that were negotiated).
 */

import type { Client } from '@modelcontextprotocol/client';

import { type McpConnection, connectToServer, safeClose } from '../client.js';
import { getServerSourcePath } from '../config.js';
import {
  type CliError,
  ErrorCode,
  capabilityNotAdvertisedError,
  invalidLogLevelError,
  invalidPromptArgsError,
  methodRemovedError,
  primitiveRequestError,
  streamTimeoutError,
} from '../errors.js';
import { type Column, formatObject, formatRows, oneLine } from '../output.js';
import {
  type CapabilityPath,
  type Era,
  LOG_LEVELS,
  MODERN_SINCE,
  type Prompt,
  type Resource,
  type ResourceTemplate,
  type ServerSummary,
  completionRef,
  eraOf,
  hasCapability,
  parsePromptArgs,
  renderPromptMessages,
} from '../primitives.js';
import {
  type CommandOptions,
  connect,
  describeError,
  exitWith,
  getServerConfigOrExit,
  loadConfigOrExit,
} from './shared.js';

/** A CLI-level failure decided while the connection is open */
class CommandError extends Error {
  constructor(readonly cliError: CliError) {
    super(cliError.message);
  }
}

/** The JSON-RPC error code an SDK error carries, if any */
function rpcCode(error: unknown): number | undefined {
  const code = (error as { code?: unknown })?.code;
  return typeof code === 'number' ? code : undefined;
}

function withCode(error: unknown): string {
  const code = rpcCode(error);
  const message = describeError(error);
  return code !== undefined && !message.includes(String(code))
    ? `JSON-RPC error ${code}: ${message}`
    : message;
}

function requireCapability(
  serverName: string,
  summary: ServerSummary,
  need: { capability: CapabilityPath; method: string }
): void {
  if (!hasCapability(summary.capabilities, need.capability)) {
    throw new CommandError(capabilityNotAdvertisedError(serverName, need.capability, need.method));
  }
}

/**
 * Connect (daemon or direct), check the capability `need` names, run `operation`, close.
 * Failures exit: auth with AUTH_ERROR, connection with NETWORK_ERROR, a missing
 * capability with CLIENT_ERROR, a server error with SERVER_ERROR and its JSON-RPC code.
 */
async function withPrimitive<T>(
  serverName: string,
  options: CommandOptions,
  need: { capability?: CapabilityPath; method: string },
  operation: (connection: McpConnection) => Promise<T>
): Promise<T> {
  const config = await loadConfigOrExit(options.configPath);
  getServerConfigOrExit(config, serverName);

  let connection: McpConnection;
  try {
    connection = await connect(config, serverName);
  } catch (error) {
    if (rpcCode(error) === ErrorCode.AUTH_ERROR) {
      console.error((error as Error).message);
      process.exit(ErrorCode.AUTH_ERROR);
    }
    return exitWith({
      code: ErrorCode.NETWORK_ERROR,
      type: 'SERVER_CONNECTION_FAILED',
      message: `Failed to connect to server "${serverName}"`,
      details: describeError(error),
    });
  }

  let failure: unknown;
  try {
    if (need.capability) {
      const summary = await connection.op('summary', {});
      requireCapability(serverName, summary, { capability: need.capability, method: need.method });
    }
    return await operation(connection);
  } catch (error) {
    failure = error;
  } finally {
    await safeClose(connection.close);
  }

  if (failure instanceof CommandError) return exitWith(failure.cliError);
  if (rpcCode(failure) === ErrorCode.AUTH_ERROR) {
    console.error((failure as Error).message);
    process.exit(ErrorCode.AUTH_ERROR);
  }
  return exitWith(primitiveRequestError(serverName, need.method, withCode(failure)));
}

// ============================================================================
// resource ls / resource template ls
// ============================================================================

function sizeText(size: number | undefined): string {
  if (size === undefined) return '-';
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

const RESOURCE_COLUMNS: Column<Resource>[] = [
  { header: 'URI', value: (r) => r.uri, truncate: 60 },
  { header: 'NAME', value: (r) => r.name, truncate: 30 },
  { header: 'MIME', value: (r) => r.mimeType ?? '-' },
  { header: 'SIZE', value: (r) => sizeText(r.size) },
  { header: 'DESCRIPTION', value: (r) => oneLine(r.title ?? r.description), truncate: 50 },
];

const TEMPLATE_COLUMNS: Column<ResourceTemplate>[] = [
  { header: 'URI TEMPLATE', value: (t) => t.uriTemplate, truncate: 60 },
  { header: 'NAME', value: (t) => t.name, truncate: 30 },
  { header: 'MIME', value: (t) => t.mimeType ?? '-' },
  { header: 'DESCRIPTION', value: (t) => oneLine(t.title ?? t.description), truncate: 50 },
];

function printRows<Row>(
  rows: Row[],
  columns: Column<Row>[],
  key: (row: Row) => string,
  options: CommandOptions
): void {
  if (options.quiet) {
    if (rows.length > 0) console.log(rows.map(key).join('\n'));
    return;
  }
  console.log(formatRows(rows, columns, options));
}

/** `resource ls <server>`: resources/list, every page */
export async function resourceLsCommand(server: string, options: CommandOptions): Promise<void> {
  const listing = await withPrimitive(
    server,
    options,
    { capability: 'resources', method: 'resources/list' },
    (connection) => connection.op('listResources', {})
  );
  printRows(listing.items, RESOURCE_COLUMNS, (r) => r.uri, options);
}

/** `resource template ls <server>`: resources/templates/list, every page */
export async function resourceTemplateLsCommand(
  server: string,
  options: CommandOptions
): Promise<void> {
  const listing = await withPrimitive(
    server,
    options,
    { capability: 'resources', method: 'resources/templates/list' },
    (connection) => connection.op('listResourceTemplates', {})
  );
  printRows(listing.items, TEMPLATE_COLUMNS, (t) => t.uriTemplate, options);
}

// ============================================================================
// prompt ls / prompt get
// ============================================================================

function argumentList(prompt: Prompt): string {
  const args = prompt.arguments ?? [];
  if (args.length === 0) return '-';
  return args.map((a) => `${a.name}${a.required ? '*' : ''}`).join(', ');
}

const PROMPT_COLUMNS: Column<Prompt>[] = [
  { header: 'NAME', value: (p) => p.name, truncate: 40 },
  { header: 'ARGUMENTS', value: argumentList, truncate: 40 },
  { header: 'DESCRIPTION', value: (p) => oneLine(p.description ?? p.title), truncate: 60 },
];

/** `prompt ls <server>`: prompts/list, every page; `*` marks a required argument */
export async function promptLsCommand(server: string, options: CommandOptions): Promise<void> {
  const listing = await withPrimitive(
    server,
    options,
    { capability: 'prompts', method: 'prompts/list' },
    (connection) => connection.op('listPrompts', {})
  );
  printRows(listing.items, PROMPT_COLUMNS, (p) => p.name, options);
}

/** `prompt get <server> <name> [key=value...|json]`: prompts/get, messages as text */
export async function promptGetCommand(
  server: string,
  name: string,
  words: string[],
  options: CommandOptions
): Promise<void> {
  let args: Record<string, string>;
  try {
    args = parsePromptArgs(words, options.argPairs);
  } catch (error) {
    return exitWith(invalidPromptArgsError((error as Error).message));
  }

  const result = await withPrimitive(
    server,
    options,
    { capability: 'prompts', method: 'prompts/get' },
    (connection) => connection.op('getPrompt', { name, arguments: args })
  );
  if (options.format) {
    console.log(formatObject(result, options.format));
    return;
  }
  console.log(renderPromptMessages(result.messages));
}

// ============================================================================
// complete
// ============================================================================

/**
 * `complete <server> <prompt|uriTemplate> <argument> [prefix]`: completion/complete;
 * `--arg k=v` pairs are the already-resolved arguments (`context.arguments`)
 */
export async function completeCommand(
  server: string,
  target: string,
  argument: string,
  prefix: string,
  options: CommandOptions
): Promise<void> {
  let context: Record<string, string>;
  try {
    context = parsePromptArgs([], options.argPairs);
  } catch (error) {
    return exitWith(invalidPromptArgsError((error as Error).message));
  }

  const result = await withPrimitive(
    server,
    options,
    { capability: 'completions', method: 'completion/complete' },
    (connection) =>
      connection.op('complete', {
        ref: completionRef(target),
        argument: { name: argument, value: prefix },
        ...(Object.keys(context).length > 0 && { context: { arguments: context } }),
      })
  );
  if (options.format) {
    console.log(formatObject(result.completion, options.format));
    return;
  }
  const { values, total, hasMore } = result.completion;
  if (values.length > 0) console.log(values.join('\n'));
  if (hasMore || (total !== undefined && total > values.length)) {
    console.error(`(${values.length} of ${total ?? 'more'} values; type more to narrow)`);
  }
}

// ============================================================================
// ping
// ============================================================================

/**
 * `ping <server>`: one liveness request, timed (not the connect). Legacy servers get
 * `ping`; 2026-07-28 removed it, so a modern server gets `server/discover`, which it MUST
 * implement, and the CLI says which method it timed.
 */
export async function pingCommand(server: string, options: CommandOptions): Promise<void> {
  const { ms, method } = await withPrimitive(server, options, { method: 'ping' }, (connection) =>
    connection.op('ping', {})
  );
  if (options.format) {
    console.log(formatObject({ server, ms, method }, options.format));
    return;
  }
  const via = method === 'ping' ? '' : ` (${method}: ${MODERN_SINCE} has no ping)`;
  console.log(`pong from ${server} in ${ms < 10 ? ms.toFixed(1) : Math.round(ms)} ms${via}`);
}

// ============================================================================
// Streams: resource watch, log (always a direct connection: they need notifications)
// ============================================================================

interface Stream {
  /** Run once Ctrl-C arrives, before the connection closes */
  stop: () => Promise<void>;
  /** Settles if the server ends the stream on its own */
  ended?: Promise<string>;
  /** Settles once `--count` events have arrived: a clean end, like Ctrl-C */
  counted?: Promise<void>;
  /** Events so far, for the `--timeout` report */
  seen?: () => number;
}

/**
 * Open a direct session (never the daemon: notifications must reach this process),
 * check the capability, let `start` pick its methods by the negotiated era, then wait for
 * Ctrl-C and run the stream's `stop` before closing
 */
async function streamUntilInterrupted(
  serverName: string,
  options: CommandOptions,
  need: {
    capability: CapabilityPath;
    method: (era: Era) => string;
    /** Refuse an era that has no method for this, before anything is sent */
    refuse?: (era: Era, protocolVersion: string | undefined) => CliError | undefined;
  },
  start: (client: Client, era: Era) => Promise<Stream>
): Promise<void> {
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
    if (rpcCode(error) === ErrorCode.AUTH_ERROR) {
      console.error((error as Error).message);
      process.exit(ErrorCode.AUTH_ERROR);
    }
    return exitWith({
      code: ErrorCode.NETWORK_ERROR,
      type: 'SERVER_CONNECTION_FAILED',
      message: `Failed to connect to server "${serverName}"`,
      details: describeError(error),
    });
  }

  const era = eraOf(client.getNegotiatedProtocolVersion());
  const method = need.method(era);
  const refusal = need.refuse?.(era, client.getNegotiatedProtocolVersion());
  if (refusal) {
    await safeClose(close);
    return exitWith(refusal);
  }
  if (!hasCapability(client.getServerCapabilities(), need.capability)) {
    await safeClose(close);
    return exitWith(capabilityNotAdvertisedError(serverName, need.capability, method));
  }

  // The first Ctrl-C ends the stream cleanly (unsubscribe, close, exit 0) instead of the
  // CLI's default exit 130; a second one during that cleanup still exits at once
  process.removeAllListeners('SIGINT');
  process.removeAllListeners('SIGTERM');
  const interrupted = new Promise<string>((resolve) => {
    const onSignal = (signal: NodeJS.Signals) => {
      process.removeAllListeners('SIGINT');
      process.removeAllListeners('SIGTERM');
      process.on('SIGINT', () => process.exit(130));
      process.on('SIGTERM', () => process.exit(143));
      resolve(signal === 'SIGINT' || signal === 'SIGTERM' ? 'interrupted' : signal);
    };
    process.once('SIGINT', onSignal);
    process.once('SIGTERM', onSignal);
  });
  const closed = new Promise<string>((resolve) => {
    // oxlint-disable-next-line unicorn/prefer-add-event-listener -- the SDK exposes only this callback
    client.onclose = () => resolve('the connection closed');
  });

  let stream: Stream;
  try {
    stream = await start(client, era);
  } catch (error) {
    await safeClose(close);
    if (error instanceof CommandError) return exitWith(error.cliError);
    return exitWith(primitiveRequestError(serverName, method, withCode(error)));
  }

  // --timeout ends the stream like Ctrl-C; it is a failure only when --count was not met
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut =
    options.timeoutMs === undefined
      ? undefined
      : new Promise<string>((resolve) => {
          timer = setTimeout(() => resolve('timeout'), options.timeoutMs);
        });
  const why = await Promise.race([
    interrupted,
    closed,
    ...(stream.ended ? [stream.ended] : []),
    ...(stream.counted ? [stream.counted.then(() => 'counted')] : []),
    ...(timedOut ? [timedOut] : []),
  ]);
  clearTimeout(timer);
  if (!['interrupted', 'counted', 'timeout'].includes(why)) {
    await safeClose(close);
    return exitWith({
      code: ErrorCode.NETWORK_ERROR,
      type: 'STREAM_ENDED',
      message: `Server "${serverName}" ended the stream: ${why}`,
    });
  }
  try {
    await stream.stop();
  } catch (error) {
    console.error(`Warning: stopping ${method} failed: ${withCode(error)}`);
  }
  await safeClose(close);
  if (why === 'timeout' && options.count !== undefined) {
    return exitWith(
      streamTimeoutError(serverName, stream.seen?.() ?? 0, options.count, options.timeoutMs ?? 0)
    );
  }
}

function stamp(): string {
  return new Date().toISOString();
}

/**
 * `resource watch <server> <uri...>`: print one line per notifications/resources/updated
 * until Ctrl-C. Legacy: resources/subscribe each URI, resources/unsubscribe on exit.
 * Modern (2026-07-28 removed subscribe): one subscriptions/listen with
 * `resourceSubscriptions`, checked against the acknowledged filter, cancelled on exit.
 */
export async function resourceWatchCommand(
  server: string,
  uris: string[],
  options: CommandOptions
): Promise<void> {
  const json = options.format === 'json';
  await streamUntilInterrupted(
    server,
    options,
    {
      capability: 'resources.subscribe',
      method: (era) => (era === 'modern' ? 'subscriptions/listen' : 'resources/subscribe'),
    },
    async (client, era) => {
      let seen = 0;
      const { promise, resolve: reached } = Promise.withResolvers<void>();
      const counted = options.count === undefined ? undefined : promise;
      client.setNotificationHandler('notifications/resources/updated', (notification) => {
        // Past --count the stream is closing: an update racing the unsubscribe is not printed
        if (options.count !== undefined && seen >= options.count) return;
        const { uri } = notification.params;
        seen += 1;
        console.log(json ? JSON.stringify({ time: stamp(), uri }) : `${stamp()} updated ${uri}`);
        if (seen === options.count) reached();
      });
      const limits = { counted, seen: () => seen };

      if (era === 'legacy') {
        for (const uri of uris) await client.subscribeResource({ uri });
        console.error(
          `Watching ${uris.join(', ')} on ${server} (resources/subscribe); Ctrl-C to stop`
        );
        return {
          ...limits,
          stop: async () => {
            for (const uri of uris) await client.unsubscribeResource({ uri });
          },
        };
      }

      const subscription = await client.listen({ resourceSubscriptions: uris });
      const honored = new Set(subscription.honoredFilter.resourceSubscriptions ?? []);
      const refused = uris.filter((uri) => !honored.has(uri));
      if (refused.length === uris.length) {
        await subscription.close();
        throw new CommandError(
          primitiveRequestError(
            server,
            'subscriptions/listen',
            `the server acknowledged none of the requested URIs (${refused.join(', ')})`
          )
        );
      }
      if (refused.length > 0) {
        console.error(`Warning: ${server} did not acknowledge ${refused.join(', ')}`);
      }
      console.error(
        `Watching ${[...honored].join(', ')} on ${server} (subscriptions/listen); Ctrl-C to stop`
      );
      return {
        ...limits,
        stop: () => subscription.close(),
        ended: subscription.closed.then((how) =>
          how === 'graceful' ? 'it closed the subscription' : 'the subscription dropped'
        ),
      };
    }
  );
}

/**
 * `log <server> [level]`: legacy only. logging/setLevel, then print each
 * notifications/message (time, level, logger, data) until Ctrl-C. 2026-07-28 removed
 * logging/setLevel: a modern server logs only on the stream of a request that sets
 * `_meta["io.modelcontextprotocol/logLevel"]`, so there is no session log to follow.
 */
export async function logCommand(
  server: string,
  level: string | undefined,
  options: CommandOptions
): Promise<void> {
  const chosen = level ?? 'info';
  if (!LOG_LEVELS.includes(chosen as (typeof LOG_LEVELS)[number])) {
    return exitWith(invalidLogLevelError(chosen, LOG_LEVELS));
  }
  const json = options.format === 'json';
  await streamUntilInterrupted(
    server,
    options,
    {
      capability: 'logging',
      method: () => 'logging/setLevel',
      refuse: (era, version) =>
        era === 'modern'
          ? methodRemovedError(
              server,
              version ?? MODERN_SINCE,
              'logging/setLevel',
              `since ${MODERN_SINCE} a server sends notifications/message only on the stream of a request whose _meta sets io.modelcontextprotocol/logLevel, so there is no session log to follow`
            )
          : undefined,
    },
    async (client) => {
      client.setNotificationHandler('notifications/message', (notification) => {
        const { level: lvl, logger, data } = notification.params;
        if (json) {
          console.log(JSON.stringify({ time: stamp(), level: lvl, logger, data }));
          return;
        }
        const text = typeof data === 'string' ? data : JSON.stringify(data);
        console.log(`${stamp()} ${lvl} ${logger ? `${logger}: ` : ''}${text}`);
      });
      await client.setLoggingLevel(chosen as (typeof LOG_LEVELS)[number]);
      console.error(`Logging ${server} at ${chosen} and above; Ctrl-C to stop`);
      return { stop: async () => {} };
    }
  );
}

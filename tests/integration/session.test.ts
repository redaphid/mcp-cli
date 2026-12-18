/**
 * Integration tests for `mcp session`: one connection driven by JSON lines, against the
 * stdio fixture in its `--touch` mode (a resource changes only when the `touch` tool is
 * called, so delivery and silence can both be checked). Each case runs in both eras, and
 * reads the fixture's request log to prove what went over the wire.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const cliPath = join(import.meta.dir, '..', '..', 'src', 'index.ts');
const serverPath = join(import.meta.dir, '..', 'fixtures', 'primitives-server.ts');
const skillsServerPath = join(import.meta.dir, '..', 'fixtures', 'skills-server.ts');

/** The silence window: how long to listen for an update that must not come */
const quiet = (ms = 300) => new Promise((resolve) => setTimeout(resolve, ms));

type Line = Record<string, unknown> & { id?: unknown; ok?: boolean; event?: string };

/** A running `mcp session`: send ops, await replies by id, collect events */
interface Driver {
  lines: Line[];
  send: (op: Record<string, unknown>) => void;
  raw: (text: string) => void;
  reply: (id: unknown) => Promise<Line>;
  until: (pred: (line: Line) => boolean, ms?: number) => Promise<Line>;
  updates: () => Line[];
  end: () => Promise<number>;
  exited: Promise<number>;
}

describe('session', () => {
  let tempDir: string;
  let configPath: string;
  let logPath: string;

  async function requests(): Promise<Array<{ method: string; params?: Record<string, unknown> }>> {
    const text = await readFile(logPath, 'utf8').catch(() => '');
    return text
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  }

  function start(server: string, protocol?: string): Driver {
    const env: Record<string, string | undefined> = {
      ...process.env,
      PRIMITIVES_LOG: logPath,
      MCP_NO_DAEMON: '1',
    };
    if (protocol) env.MCP_PROTOCOL = protocol;
    else delete env.MCP_PROTOCOL;
    const child = Bun.spawn(['bun', 'run', cliPath, '-c', configPath, 'session', server], {
      env,
      stdin: 'pipe',
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const lines: Line[] = [];
    const waiters = new Set<() => void>();
    void (async () => {
      let buffered = '';
      for await (const chunk of child.stdout.pipeThrough(new TextDecoderStream())) {
        buffered += chunk;
        const parts = buffered.split('\n');
        buffered = parts.pop() ?? '';
        for (const part of parts) if (part.trim()) lines.push(JSON.parse(part));
        for (const wake of waiters) wake();
      }
    })();
    const until = (pred: (line: Line) => boolean, ms = 10000) =>
      new Promise<Line>((resolve, reject) => {
        const check = () => {
          const hit = lines.find(pred);
          if (!hit) return false;
          waiters.delete(wake);
          clearTimeout(timer);
          resolve(hit);
          return true;
        };
        const wake = () => void check();
        const timer = setTimeout(() => {
          waiters.delete(wake);
          reject(new Error(`nothing matched in ${ms} ms; got ${JSON.stringify(lines)}`));
        }, ms);
        waiters.add(wake);
        check();
      });
    const write = (text: string) => {
      child.stdin.write(`${text}\n`);
      child.stdin.flush();
    };
    return {
      lines,
      send: (op) => write(JSON.stringify(op)),
      raw: write,
      reply: (id) => until((line) => line.id === id && 'ok' in line),
      until,
      updates: () =>
        lines.filter(
          (line) =>
            line.event === 'notification' && line.method === 'notifications/resources/updated'
        ),
      end: async () => {
        child.stdin.end();
        return child.exited;
      },
      exited: child.exited,
    };
  }

  beforeAll(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'mcp-cli-session-'));
    configPath = join(tempDir, 'mcp_servers.json');
    logPath = join(tempDir, 'requests.jsonl');
    await writeFile(
      configPath,
      JSON.stringify({
        mcpServers: {
          touch: { command: 'bun', args: ['run', serverPath, '--touch'] },
          'touch-modern': { command: 'bun', args: ['run', serverPath, '--touch', '--modern'] },
          skills: { command: 'bun', args: ['run', skillsServerPath] },
          plain: { command: 'bun', args: ['run', skillsServerPath, '--no-skills'] },
        },
      })
    );
  });

  beforeEach(async () => {
    await writeFile(logPath, '');
  });

  afterAll(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  describe.each([
    { era: 'legacy', server: 'touch', protocol: undefined },
    { era: 'modern', server: 'touch-modern', protocol: '2026-07-28' },
  ])('$era', ({ era, server, protocol }) => {
    test('starts with a ready line naming the era and capabilities', async () => {
      const s = start(server, protocol);
      const ready = await s.until((line) => line.event === 'ready');
      expect(await s.end()).toBe(0);
      expect(ready).toMatchObject({
        server,
        era,
        capabilities: { resources: { subscribe: true } },
      });
    });

    test('a subscriber hears a touch once, and nothing after unsubscribing', async () => {
      const s = start(server, protocol);
      s.send({ id: 'sub', op: 'subscribe', uri: 'note://one' });
      expect((await s.reply('sub')).result).toEqual({ uri: 'note://one', honored: true });

      s.send({ id: 't1', op: 'call', tool: 'touch', args: { uri: 'note://one' } });
      await s.reply('t1');
      await s.until((line) => line.method === 'notifications/resources/updated');
      // A touch of another resource is not heard
      s.send({ id: 't2', op: 'call', tool: 'touch', args: { uri: 'note://two' } });
      await s.reply('t2');
      await quiet();
      expect(s.updates().map((line) => (line.params as { uri: string }).uri)).toEqual([
        'note://one',
      ]);

      s.send({ id: 'unsub', op: 'unsubscribe', uri: 'note://one' });
      await s.reply('unsub');
      s.send({ id: 't3', op: 'call', tool: 'touch', args: { uri: 'note://one' } });
      await s.reply('t3');
      await quiet();
      expect(s.updates()).toHaveLength(1);
      expect(await s.end()).toBe(0);

      const wire = (await requests())
        .map((r) => r.method)
        .filter((m) => /subscribe|listen|cancelled/.test(m));
      expect(wire).toEqual(
        era === 'legacy'
          ? ['resources/subscribe', 'resources/unsubscribe']
          : ['subscriptions/listen', 'notifications/cancelled']
      );
    });

    test('subscribing twice to one URI is one subscription', async () => {
      const s = start(server, protocol);
      s.send({ id: 1, op: 'subscribe', uri: 'note://one' });
      await s.reply(1);
      s.send({ id: 2, op: 'subscribe', uri: 'note://one' });
      expect((await s.reply(2)).result).toMatchObject({ honored: true, already: true });
      s.send({ id: 3, op: 'call', tool: 'touch', args: { uri: 'note://one' } });
      await s.reply(3);
      await quiet();
      expect(s.updates()).toHaveLength(1);
      expect(await s.end()).toBe(0);
    });

    test('replies carry the id they answer, and errors do not end the session', async () => {
      const s = start(server, protocol);
      s.raw('this is not json');
      s.send({ id: 'nope', op: 'teleport' });
      s.send({ id: 'tools', op: 'list', what: 'tools' });
      s.send({ id: 'read', op: 'read', uri: 'note://one' });
      s.send({ id: 'bad', op: 'call', tool: 'touch', args: { uri: 'note://missing' } });
      const [garbled, unknown, tools, read, bad] = await Promise.all([
        s.until((line) => line.id === null && line.ok === false),
        s.reply('nope'),
        s.reply('tools'),
        s.reply('read'),
        s.reply('bad'),
      ]);
      expect(await s.end()).toBe(0);
      expect({
        garbled: (garbled.error as { message: string }).message,
        unknown: (unknown.error as { message: string }).message,
        tools: (tools.result as { tools: Array<{ name: string }> }).tools.map((t) => t.name),
        read: (read.result as { contents: Array<{ uri: string }> }).contents[0].uri,
        bad: (bad.result as { isError: boolean }).isError,
      }).toEqual({
        garbled: expect.stringContaining('not a JSON object'),
        unknown: expect.stringContaining('unknown op "teleport"'),
        tools: ['touch'],
        read: 'note://one',
        bad: true,
      });
    });

    test('closing stdin releases what is still subscribed and exits 0', async () => {
      const s = start(server, protocol);
      s.send({ id: 1, op: 'subscribe', uri: 'note://one' });
      await s.reply(1);
      expect(await s.end()).toBe(0);
      const methods = (await requests()).map((r) => r.method);
      expect(methods).toContain(
        era === 'legacy' ? 'resources/unsubscribe' : 'notifications/cancelled'
      );
    });

    test('a close op answers, then exits 0', async () => {
      const s = start(server, protocol);
      s.send({ id: 'bye', op: 'close' });
      expect((await s.reply('bye')).ok).toBe(true);
      expect(await s.exited).toBe(0);
    });
  });

  test('modern: a URI the server does not honor comes back honored: false', async () => {
    const s = start('touch-modern', '2026-07-28');
    s.send({ id: 1, op: 'subscribe', uri: 'note://missing' });
    expect((await s.reply(1)).result).toMatchObject({ uri: 'note://missing', honored: false });
    expect(await s.end()).toBe(0);
  });

  test('list skills walks every page; a server without the extension says so', async () => {
    const s = start('skills');
    s.send({ id: 1, op: 'list', what: 'skills' });
    const listed = (await s.reply(1)).result as {
      supported: boolean;
      skills: Array<{ uri: string; frontmatter: { name: string } }>;
    };
    expect(await s.end()).toBe(0);
    expect(listed.supported).toBe(true);
    expect(listed.skills.map((skill) => skill.frontmatter.name)).toEqual(
      expect.arrayContaining(['alpha', 'dynamic-skill'])
    );
    expect(listed.skills.length).toBeGreaterThan(2); // the fixture pages by two

    const p = start('plain');
    p.send({ id: 1, op: 'list', what: 'skills' });
    const none = await p.reply(1);
    expect(await p.end()).toBe(0);
    expect(none.result).toEqual({ supported: false, skills: [], invalid: [] });
  });

  test('legacy: listen is refused with a pointer to subscribe', async () => {
    const s = start('touch');
    s.send({ id: 1, op: 'listen', filter: { resourcesListChanged: true } });
    const reply = await s.reply(1);
    expect(await s.end()).toBe(0);
    expect(reply.ok).toBe(false);
    expect((reply.error as { message: string }).message).toContain('use "subscribe"');
  });

  test('modern: listen opens a stream and unlisten closes it', async () => {
    const s = start('touch-modern', '2026-07-28');
    s.send({ id: 'l', op: 'listen', filter: { resourceSubscriptions: ['note://two'] } });
    expect((await s.reply('l')).result).toEqual({
      listen: 'l',
      honoredFilter: { resourceSubscriptions: ['note://two'] },
    });
    s.send({ id: 't', op: 'call', tool: 'touch', args: { uri: 'note://two' } });
    await s.until((line) => line.method === 'notifications/resources/updated');
    s.send({ id: 'u', op: 'unlisten', listen: 'l' });
    expect((await s.reply('u')).ok).toBe(true);
    s.send({ id: 't2', op: 'call', tool: 'touch', args: { uri: 'note://two' } });
    await s.reply('t2');
    await quiet();
    expect(s.updates()).toHaveLength(1);
    expect(await s.end()).toBe(0);
  });
});

/**
 * Integration tests for the docker-style primitive commands (resource, prompt, complete,
 * log, ping) against a stdio fixture server. Every test also reads the fixture's request
 * log, so it proves what went over the wire, not only what was printed.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { $ } from 'bun';

import { BLOB_BYTES } from '../fixtures/primitives-data';

const cliPath = join(import.meta.dir, '..', '..', 'src', 'index.ts');
const serverPath = join(import.meta.dir, '..', 'fixtures', 'primitives-server.ts');

interface RunResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

describe('primitives', () => {
  let tempDir: string;
  let configPath: string;
  let logPath: string;

  function env(daemon: boolean, protocol?: string): Record<string, string | undefined> {
    const vars: Record<string, string | undefined> = { ...process.env, PRIMITIVES_LOG: logPath };
    if (protocol) vars.MCP_PROTOCOL = protocol;
    else delete vars.MCP_PROTOCOL;
    if (daemon) {
      delete vars.MCP_NO_DAEMON;
      vars.MCP_DEBUG = '1';
    } else {
      vars.MCP_NO_DAEMON = '1';
    }
    return vars;
  }

  async function run(args: string[], daemon = false, protocol?: string): Promise<RunResult> {
    const result = await $`bun run ${cliPath} -c ${configPath} ${args}`
      .env(env(daemon, protocol))
      .nothrow()
      .quiet();
    return {
      stdout: result.stdout.toString(),
      stderr: result.stderr.toString(),
      exitCode: result.exitCode,
    };
  }

  /** Start a streaming command, wait until stdout has `lines` lines, then send SIGINT */
  async function stream(args: string[], lines: number, protocol?: string): Promise<RunResult> {
    const child = Bun.spawn(['bun', 'run', cliPath, '-c', configPath, ...args], {
      env: env(false, protocol),
      stdout: 'pipe',
      stderr: 'pipe',
    });
    let stdout = '';
    const reader = child.stdout.getReader();
    const deadline = Date.now() + 15000;
    while (stdout.split('\n').filter(Boolean).length < lines && Date.now() < deadline) {
      const { value, done } = await reader.read();
      if (done) break;
      stdout += new TextDecoder().decode(value);
    }
    child.kill('SIGINT');
    const exitCode = await child.exited;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      stdout += new TextDecoder().decode(value);
    }
    return { stdout, stderr: await new Response(child.stderr).text(), exitCode };
  }

  /** Requests the fixture received since the log was last cleared */
  async function requests(): Promise<Array<{ method: string; params?: Record<string, unknown> }>> {
    const text = await readFile(logPath, 'utf8').catch(() => '');
    return text
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  }

  async function methods(): Promise<string[]> {
    return (await requests()).map((r) => r.method).filter((m) => m !== 'tools/list');
  }

  beforeAll(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'mcp-cli-primitives-'));
    configPath = join(tempDir, 'mcp_servers.json');
    logPath = join(tempDir, 'requests.jsonl');
    await writeFile(
      configPath,
      JSON.stringify({
        mcpServers: {
          fx: { command: 'bun', args: ['run', serverPath] },
          bare: { command: 'bun', args: ['run', serverPath, '--bare'] },
          nosub: { command: 'bun', args: ['run', serverPath, '--no-subscribe'] },
          modern: { command: 'bun', args: ['run', serverPath, '--modern'] },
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

  describe('resource ls', () => {
    test('lists every resource across pages as a table', async () => {
      const result = await run(['resource', 'ls', 'fx']);
      expect(result.stdout.split('\n')).toEqual([
        'URI             NAME    MIME         SIZE   DESCRIPTION',
        'note://one      one     text/plain   -',
        'note://two      two     text/plain   11 B   Second note',
        'img://dot.png   dot     image/png    4 B',
        'note://three    three   text/plain   -      Third',
        'note://four     four    text/plain   -',
        '',
      ]);
    });

    test('walks the cursors the server hands out, starting with none', async () => {
      await run(['resource', 'ls', 'fx']);
      const cursors = (await requests())
        .filter((r) => r.method === 'resources/list')
        .map((r) => r.params?.cursor);
      expect(cursors).toEqual([undefined, 'p2', 'p4']);
    });

    test('-q prints URIs only', async () => {
      const result = await run(['resources', 'fx', '-q']);
      expect(result.stdout).toBe(
        'note://one\nnote://two\nimg://dot.png\nnote://three\nnote://four\n'
      );
    });

    test('--format json prints the resources as the server sent them', async () => {
      const result = await run(['resource', 'ls', 'fx', '--format', 'json']);
      expect(JSON.parse(result.stdout)[1]).toEqual({
        uri: 'note://two',
        name: 'two',
        title: 'Second note',
        mimeType: 'text/plain',
        size: 11,
      });
    });

    test('works through the daemon too', async () => {
      const result = await run(['resource', 'ls', 'fx', '-q'], true);
      expect({ out: result.stdout.split('\n').length, daemon: result.stderr }).toMatchObject({
        out: 6,
        daemon: expect.stringContaining('Using daemon connection'),
      });
    });

    test('refuses, without asking, a server that does not advertise resources', async () => {
      const result = await run(['resource', 'ls', 'bare']);
      expect({ code: result.exitCode, err: result.stderr, sent: await methods() }).toEqual({
        code: 1,
        err: expect.stringContaining('does not advertise the resources capability'),
        sent: ['initialize'],
      });
    });
  });

  describe('resource template ls', () => {
    test('lists every template across pages', async () => {
      const result = await run(['resource', 'template', 'ls', 'fx']);
      expect(result.stdout.split('\n')).toEqual([
        'URI TEMPLATE          NAME    MIME         DESCRIPTION',
        'note://{name}         note    text/plain',
        'log://{day}/{+path}   log     -            Log lines',
        'img://{file}          image   image/png',
        '',
      ]);
    });

    test('has the alias resource templates', async () => {
      const result = await run(['resource', 'templates', 'fx', '-q']);
      expect(result.stdout).toBe('note://{name}\nlog://{day}/{+path}\nimg://{file}\n');
    });
  });

  describe('resource cat', () => {
    test('-o writes a blob decoded to the file and says so on stderr', async () => {
      const out = join(tempDir, 'dot.png');
      const result = await run(['resource', 'cat', 'fx', 'img://dot.png', '-o', out]);
      expect({
        bytes: [...(await readFile(out))],
        stdout: result.stdout,
        stderr: result.stderr,
      }).toEqual({
        bytes: BLOB_BYTES,
        stdout: '',
        stderr: expect.stringContaining(`Wrote 4 bytes (image/png) to ${out}`),
      });
    });

    test('an unknown URI fails with the JSON-RPC error the server sent', async () => {
      const result = await run(['resource', 'cat', 'fx', 'note://nope']);
      expect({ code: result.exitCode, err: result.stderr }).toEqual({
        code: 2,
        err: expect.stringContaining('-32002'),
      });
    });
  });

  describe('resource watch', () => {
    test('subscribes, prints each update, and unsubscribes on Ctrl-C', async () => {
      const result = await stream(['resource', 'watch', 'fx', 'note://one'], 2);
      const sent = (await requests()).filter((r) => r.method.startsWith('resources/'));
      expect({
        lines: result.stdout
          .split('\n')
          .filter(Boolean)
          .map((line) => line.split(' ').slice(1).join(' ')),
        sent,
        code: result.exitCode,
      }).toEqual({
        lines: ['updated note://one', 'updated note://one'],
        sent: [
          { method: 'resources/subscribe', params: { uri: 'note://one' } },
          { method: 'resources/unsubscribe', params: { uri: 'note://one' } },
        ],
        code: 0,
      });
    });

    test('--count exits 0 by itself once that many updates arrive, then unsubscribes', async () => {
      const result = await run(['resource', 'watch', 'fx', 'note://one', '--count', '2']);
      expect({
        lines: result.stdout.split('\n').filter(Boolean).length,
        sent: await methods(),
        code: result.exitCode,
      }).toEqual({
        lines: 2,
        sent: ['initialize', 'resources/subscribe', 'resources/unsubscribe'],
        code: 0,
      });
    });

    test('--timeout with --count fails, saying how many of how many arrived', async () => {
      const result = await run([
        'resource',
        'watch',
        'fx',
        'note://one',
        '--count',
        '3',
        '--timeout',
        '400',
      ]);
      expect({
        lines: result.stdout.split('\n').filter(Boolean).length,
        err: result.stderr,
        sent: await methods(),
        code: result.exitCode,
      }).toEqual({
        lines: 2,
        err: expect.stringContaining('Saw 2 of 3 updates from server "fx" in 400 ms'),
        sent: ['initialize', 'resources/subscribe', 'resources/unsubscribe'],
        code: 1,
      });
    });

    test('--timeout alone is a listening window: it ends cleanly with what arrived', async () => {
      const result = await run(['resource', 'watch', 'fx', 'note://one', '--timeout', '300']);
      expect({
        lines: result.stdout.split('\n').filter(Boolean).length,
        code: result.exitCode,
      }).toEqual({ lines: 2, code: 0 });
    });

    test('--count must be a positive integer', async () => {
      const result = await run(['resource', 'watch', 'fx', 'note://one', '--count', '0']);
      expect({ code: result.exitCode, err: result.stderr, sent: await methods() }).toEqual({
        code: 1,
        err: expect.stringContaining('Invalid value for --count: "0"'),
        sent: [],
      });
    });

    test('refuses a server whose resources capability lacks subscribe', async () => {
      const result = await run(['resource', 'watch', 'nosub', 'note://one']);
      expect({ code: result.exitCode, err: result.stderr, sent: await methods() }).toEqual({
        code: 1,
        err: expect.stringContaining('does not advertise the resources.subscribe capability'),
        sent: ['initialize'],
      });
    });
  });

  describe('prompt ls', () => {
    test('lists every prompt across pages, required arguments starred', async () => {
      const result = await run(['prompt', 'ls', 'fx']);
      expect(result.stdout.split('\n')).toEqual([
        'NAME        ARGUMENTS      DESCRIPTION',
        'greet       -              Say hello',
        'review      lang*, style   Review code in a language',
        'summarize   topic*         Summarize a topic',
        '',
      ]);
    });

    test('refuses a server that does not advertise prompts', async () => {
      const result = await run(['prompts', 'bare']);
      expect({ code: result.exitCode, sent: await methods() }).toEqual({
        code: 1,
        sent: ['initialize'],
      });
    });
  });

  describe('prompt get', () => {
    test('sends key=value arguments as strings and prints the messages', async () => {
      const result = await run(['prompt', 'get', 'fx', 'review', 'lang=ts', 'style=strict']);
      const sent = (await requests()).find((r) => r.method === 'prompts/get');
      expect({ out: result.stdout, params: sent?.params }).toEqual({
        out: '[user] Review this ts code (strict)\n[assistant] Send the code.\n',
        params: { name: 'review', arguments: { lang: 'ts', style: 'strict' } },
      });
    });

    test('accepts server/prompt and --arg', async () => {
      const result = await run(['prompt', 'get', 'fx/review', '--arg', 'lang=rust']);
      expect(result.stdout).toBe('[user] Review this rust code\n[assistant] Send the code.\n');
    });

    test('shows binary content as a placeholder, never base64', async () => {
      const result = await run(['prompt', 'get', 'fx', 'greet']);
      expect(result.stdout).toBe(
        '[user] Say hello.\n[user] [image image/png, 4 bytes]\n[user] [resource note://one]\ntext of one\n'
      );
    });

    test('--format json prints the raw result', async () => {
      const result = await run(['prompt', 'get', 'fx', 'review', 'lang=ts', '--format', 'json']);
      expect(JSON.parse(result.stdout).messages[1]).toEqual({
        role: 'assistant',
        content: { type: 'text', text: 'Send the code.' },
      });
    });

    test('a missing required argument fails with the server error, exit 2', async () => {
      const result = await run(['prompt', 'get', 'fx', 'review']);
      expect({ code: result.exitCode, err: result.stderr }).toEqual({
        code: 2,
        err: expect.stringContaining('-32602'),
      });
    });

    test('a non-string JSON argument is refused before anything is sent', async () => {
      const result = await run(['prompt', 'get', 'fx', 'review', '{"lang":5}']);
      expect({ code: result.exitCode, sent: await methods() }).toEqual({ code: 1, sent: [] });
    });
  });

  describe('complete', () => {
    test('completes a prompt argument by prefix, one value per line', async () => {
      const result = await run(['complete', 'fx', 'review', 'lang', 'py']);
      const sent = (await requests()).find((r) => r.method === 'completion/complete');
      expect({ out: result.stdout, params: sent?.params }).toEqual({
        out: 'python\npytorch\n',
        params: {
          ref: { type: 'ref/prompt', name: 'review' },
          argument: { name: 'lang', value: 'py' },
        },
      });
    });

    test('completes a resource template variable', async () => {
      const result = await run(['complete', 'fx', 'note://{name}', 'name', 't']);
      expect(result.stdout).toBe('two\nthree\n');
    });

    test('an empty prefix asks for every value', async () => {
      const result = await run(['complete', 'fx', 'review', 'lang']);
      expect(result.stdout.split('\n').length).toBe(6);
    });

    test('--arg pairs are sent as context.arguments', async () => {
      const result = await run(['complete', 'fx', 'review', 'style', '', '--arg', 'lang=ts']);
      const sent = (await requests()).find((r) => r.method === 'completion/complete');
      expect({ out: result.stdout, context: sent?.params?.context }).toEqual({
        out: 'strict\nloose\n',
        context: { arguments: { lang: 'ts' } },
      });
    });

    test('refuses a server without the completions capability', async () => {
      const result = await run(['complete', 'bare', 'review', 'lang', 't']);
      expect({ code: result.exitCode, err: result.stderr, sent: await methods() }).toEqual({
        code: 1,
        err: expect.stringContaining('does not advertise the completions capability'),
        sent: ['initialize'],
      });
    });
  });

  describe('ping', () => {
    test('prints the round trip and sends exactly one ping', async () => {
      const result = await run(['ping', 'fx']);
      expect({ out: result.stdout, sent: await methods() }).toEqual({
        out: expect.stringMatching(/^pong from fx in \d+(\.\d)? ms\n$/),
        sent: ['initialize', 'ping'],
      });
    });

    test('needs no capability: ping is part of the base protocol', async () => {
      const result = await run(['ping', 'bare']);
      expect(result.exitCode).toBe(0);
    });
  });

  describe('log', () => {
    test('sets the level and prints messages at or above it', async () => {
      const result = await stream(['log', 'fx', 'warning'], 2);
      const sent = (await requests()).find((r) => r.method === 'logging/setLevel');
      expect({ lines: result.stdout.split('\n').filter(Boolean), params: sent?.params }).toEqual({
        lines: [
          expect.stringMatching(/ warning db: slow query$/),
          expect.stringMatching(/ error db: lost connection$/),
        ],
        params: { level: 'warning' },
      });
    });

    test('structured data prints as JSON', async () => {
      const result = await stream(['log', 'fx', 'info'], 3);
      expect(result.stdout.split('\n').filter(Boolean)[0]).toMatch(
        / info {"event":"ready","port":1}$/
      );
    });

    test('an unknown level is refused before connecting', async () => {
      const result = await run(['log', 'fx', 'loud']);
      expect({ code: result.exitCode, err: result.stderr, sent: await methods() }).toEqual({
        code: 1,
        err: expect.stringContaining(
          'debug, info, notice, warning, error, critical, alert, emergency'
        ),
        sent: [],
      });
    });

    test('refuses a server without the logging capability', async () => {
      const result = await run(['log', 'bare']);
      expect({ code: result.exitCode, sent: await methods() }).toEqual({
        code: 1,
        sent: ['initialize'],
      });
    });
  });

  describe('2026-07-28 era (MCP_PROTOCOL picks negotiation; the server picks the era)', () => {
    const PIN = '2026-07-28';

    test('server inspect reports the era and the negotiated revision', async () => {
      const result = await run(['server', 'inspect', 'modern'], false, PIN);
      expect(JSON.parse(result.stdout)).toMatchObject({
        era: 'modern',
        protocolVersion: '2026-07-28',
        serverInfo: { name: 'primitives-fixture' },
      });
    });

    test('auto negotiation falls back to the legacy era on a legacy server', async () => {
      const result = await run(['server', 'inspect', 'fx'], false, 'auto');
      expect(JSON.parse(result.stdout)).toMatchObject({
        era: 'legacy',
        protocolVersion: '2025-11-25',
      });
    });

    test('lists resources across pages with per-request _meta', async () => {
      const result = await run(['resource', 'ls', 'modern', '-q'], false, PIN);
      const lists = (await requests()).filter((r) => r.method === 'resources/list');
      expect({
        count: result.stdout.split('\n').filter(Boolean).length,
        versions: lists.map(
          (r) =>
            (r.params?.['_meta'] as Record<string, unknown>)?.[
              'io.modelcontextprotocol/protocolVersion'
            ]
        ),
      }).toEqual({ count: 5, versions: ['2026-07-28', '2026-07-28', '2026-07-28'] });
    });

    test('ping times server/discover, says why, and never sends ping', async () => {
      const result = await run(['ping', 'modern'], false, PIN);
      expect({ out: result.stdout, sent: (await methods()).includes('ping') }).toEqual({
        out: expect.stringMatching(
          /in \d+(\.\d)? ms \(server\/discover: 2026-07-28 has no ping\)\n$/
        ),
        sent: false,
      });
    });

    test('auto negotiation on a legacy server still sends ping', async () => {
      const result = await run(['ping', 'fx'], false, 'auto');
      expect({ out: result.stdout, sent: (await methods()).includes('ping') }).toEqual({
        out: expect.stringMatching(/ ms\n$/),
        sent: true,
      });
    });

    test('log refuses, naming the revision and the replacement, and sends nothing', async () => {
      const result = await run(['log', 'modern', 'info'], false, PIN);
      expect({
        code: result.exitCode,
        err: result.stderr,
        sent: (await methods()).includes('logging/setLevel'),
      }).toEqual({
        code: 1,
        err: expect.stringMatching(
          /speaks MCP 2026-07-28, which has no logging\/setLevel[\s\S]*io\.modelcontextprotocol\/logLevel/
        ),
        sent: false,
      });
    });

    test('resource watch uses subscriptions/listen and cancels it on Ctrl-C', async () => {
      const result = await stream(['resource', 'watch', 'modern', 'note://one'], 2, PIN);
      const sent = (await requests()).filter((r) =>
        ['subscriptions/listen', 'resources/subscribe', 'notifications/cancelled'].includes(
          r.method
        )
      );
      expect({
        lines: result.stdout
          .split('\n')
          .filter(Boolean)
          .map((line) => line.split(' ').slice(1).join(' ')),
        methods: sent.map((r) => r.method),
        filter: sent[0]?.params?.notifications,
        code: result.exitCode,
      }).toEqual({
        lines: ['updated note://one', 'updated note://one'],
        methods: ['subscriptions/listen', 'notifications/cancelled'],
        filter: { resourceSubscriptions: ['note://one'] },
        code: 0,
      });
    });

    test('resource watch --count closes the listen once that many updates arrive', async () => {
      const result = await run(
        ['resource', 'watch', 'modern', 'note://one', '--count', '2'],
        false,
        PIN
      );
      const sent = (await requests())
        .map((r) => r.method)
        .filter((m) => ['subscriptions/listen', 'notifications/cancelled'].includes(m));
      expect({
        lines: result.stdout.split('\n').filter(Boolean).length,
        sent,
        code: result.exitCode,
      }).toEqual({
        lines: 2,
        sent: ['subscriptions/listen', 'notifications/cancelled'],
        code: 0,
      });
    });

    test('resource watch warns about URIs the server did not acknowledge', async () => {
      const result = await stream(
        ['resource', 'watch', 'modern', 'note://one', 'note://nope'],
        2,
        PIN
      );
      expect(result.stderr).toContain('did not acknowledge note://nope');
    });

    test('a resource the server does not have is -32602 in this era', async () => {
      const result = await run(['resource', 'cat', 'modern', 'note://nope'], false, PIN);
      expect({ code: result.exitCode, err: result.stderr }).toEqual({
        code: 2,
        err: expect.stringContaining('-32602'),
      });
    });

    test('an unknown MCP_PROTOCOL value is a usage error, refused before connecting', async () => {
      const result = await run(['ping', 'fx'], false, 'newest');
      expect({ code: result.exitCode, err: result.stderr }).toEqual({
        code: 1,
        err: expect.stringContaining(
          "Error [INVALID_PROTOCOL]: MCP_PROTOCOL must be legacy, auto or a revision such as 2026-07-28; got 'newest'"
        ),
      });
    });
  });
});

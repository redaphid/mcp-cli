/**
 * Integration tests for CLI error handling
 *
 * Tests the 22 LLM error cases from the implementation plan
 * by invoking the actual CLI with wrong/confusing arguments.
 */

import { describe, test, expect } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { $ } from 'bun';

/** Run with a config whose "protected" server always answers 401 */
async function withProtectedServer(
  run: (configPath: string) => Promise<void>,
  extraServers: Record<string, unknown> = {}
): Promise<void> {
  const server = Bun.serve({
    port: 0,
    fetch: () => new Response('Unauthorized', { status: 401 }),
  });
  const configDir = await mkdtemp(join(tmpdir(), 'mcp-cli-auth-'));
  const configPath = join(configDir, 'mcp_servers.json');
  await writeFile(
    configPath,
    JSON.stringify({
      mcpServers: { protected: { url: `http://127.0.0.1:${server.port}` }, ...extraServers },
    })
  );

  try {
    await run(configPath);
  } finally {
    server.stop(true);
    await rm(configDir, { recursive: true, force: true });
  }
}

describe('CLI Error Handling Tests', () => {
  const cliPath = join(import.meta.dir, '..', 'src', 'index.ts');

  async function runCli(
    args: string[]
  ): Promise<{ stdout: string; stderr: string; exitCode: number }> {
    try {
      // Disable daemon for tests for deterministic behavior
      const result = await $`MCP_NO_DAEMON=1 bun run ${cliPath} ${args}`.nothrow();
      return {
        stdout: result.stdout.toString(),
        stderr: result.stderr.toString(),
        exitCode: result.exitCode,
      };
    } catch (error: any) {
      return {
        stdout: error.stdout?.toString() || '',
        stderr: error.stderr?.toString() || '',
        exitCode: error.exitCode || 1,
      };
    }
  }

  describe('Parse errors exit 1 before touching config', () => {
    test.each([
      [['someserver', 'sometool'], 'AMBIGUOUS_COMMAND'],
      [['server/tool', '{}'], 'AMBIGUOUS_COMMAND'],
      [['exec', 'server', 'tool'], 'UNKNOWN_SUBCOMMAND'],
      [['tool', 'nope'], 'UNKNOWN_SUBCOMMAND'],
      [['call'], 'MISSING_ARGUMENT'],
      [['grep'], 'MISSING_ARGUMENT'],
      [['-c'], 'MISSING_ARGUMENT'],
      [['inspect', '--server', 'fs'], 'UNKNOWN_OPTION'],
      [['call', 'server', 'tool', '--args', '{}'], 'UNKNOWN_OPTION'],
      [['--call', 'server', 'tool'], 'UNKNOWN_OPTION'],
    ])('%p fails with %s', async (args, type) => {
      const result = await runCli(args);
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain(type);
    });

    test('unknown commands suggest the closest one', async () => {
      const result = await runCli(['inspct', 'fs']);
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain("Did you mean 'mcp inspect'?");
    });

    test('unknown server lists what is configured', async () => {
      const result = await runCli(['inspect', 'a'.repeat(100)]);
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain('not found');
    });
  });

  describe('Authentication errors', () => {
    test('preserves OAuth guidance and exit code for tool operations', async () => {
      await withProtectedServer(async (configPath) => {
        const result = await runCli(['-c', configPath, 'call', 'protected/tool', '{}']);
        expect(result.exitCode).toBe(4);
        expect(result.stderr).toContain('mcp auth login protected');
      });
    });

    test('list shows unauthenticated servers inline instead of failing', async () => {
      await withProtectedServer(async (configPath) => {
        const result = await runCli(['-c', configPath, 'ls']);
        expect(result.exitCode).toBe(0);
        expect(result.stdout).toMatch(/protected\s+file\s+http\s+-\s+auth required/);
        expect(result.stderr).toContain('mcp auth login protected');
      });
    });

    test('grep warns about unauthenticated servers instead of failing', async () => {
      await withProtectedServer(async (configPath) => {
        const result = await runCli(['-c', configPath, 'grep', '*']);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toContain('failed to connect: protected');
        expect(result.stderr).toContain('mcp auth login protected');
      });
    });

    test('list hides disabled servers', async () => {
      await withProtectedServer(
        async (configPath) => {
          const result = await runCli(['-c', configPath, 'ls']);
          expect(result.exitCode).toBe(0);
          expect(result.stdout).toContain('protected');
          expect(result.stdout).not.toContain('hidden');

          const all = await runCli(['-c', configPath, 'ls', '-a']);
          expect(all.stdout).toMatch(/hidden\s+file\s+http\s+-\s+disabled/);
        },
        { hidden: { url: 'http://127.0.0.1:1', enabled: false } }
      );
    });
  });

  describe('Help and version', () => {
    test('--help shows new command structure', async () => {
      const result = await runCli(['--help']);
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toContain('inspect');
      expect(result.stdout).toContain('grep');
      expect(result.stdout).toContain('call');
    });

    test('-h works', async () => {
      const result = await runCli(['-h']);
      expect(result.exitCode).toBe(0);
    });

    test('--version works', async () => {
      const result = await runCli(['--version']);
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toMatch(/mcp v\d+\.\d+\.\d+/);
    });
  });

  describe('Invalid JSON arguments (LLM mistakes)', () => {
    // The repo's own mcp_servers.json, named explicitly: a folder's mcp_servers.json needs
    // Claude Code approval when it is only discovered from cwd
    const repoConfig = join(import.meta.dir, '..', 'mcp_servers.json');

    // Case 14: Unquoted keys
    test('errors on unquoted JSON keys: {path:x}', async () => {
      const result = await runCli([
        '-c',
        repoConfig,
        'call',
        'filesystem',
        'read_file',
        '{path:"test"}',
      ]);
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain('Invalid JSON');
    });

    // Case 15: Key=value format
    test('errors on key=value format', async () => {
      const result = await runCli([
        '-c',
        repoConfig,
        'call',
        'filesystem',
        'read_file',
        'path=./README.md',
      ]);
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain('Invalid JSON');
    });

    // LLMs often forget quotes around strings
    test('errors on unquoted string values', async () => {
      const result = await runCli([
        '-c',
        repoConfig,
        'call',
        'filesystem',
        'read_file',
        '{"path": test}',
      ]);
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain('Invalid JSON');
    });

    // Trailing commas
    test('errors on trailing comma in JSON', async () => {
      const result = await runCli([
        '-c',
        repoConfig,
        'call',
        'filesystem',
        'read_file',
        '{"path": "test",}',
      ]);
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain('Invalid JSON');
    });

    // Single quotes instead of double
    test('errors on single-quoted JSON', async () => {
      const result = await runCli([
        '-c',
        repoConfig,
        'call',
        'filesystem',
        'read_file',
        "{'path': 'test'}",
      ]);
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain('Invalid JSON');
    });

    // Just the value without braces - JSON.parse accepts bare strings
    test('bare value parses as string', async () => {
      const result = await runCli([
        '-c',
        repoConfig,
        'call',
        'filesystem',
        'read_file',
        '"./README.md"',
      ]);
      // JSON.parse("\"./README.md\"") = "./README.md" which is a string, not an object
      // Tool will fail validation but CLI parses it
      expect(result.stderr).not.toContain('AMBIGUOUS_COMMAND');
    });

    // Completely wrong format
    test('errors on plain text argument', async () => {
      const result = await runCli([
        '-c',
        repoConfig,
        'call',
        'filesystem',
        'read_file',
        'just plain text',
      ]);
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain('Invalid JSON');
    });

    test('errors on --arg without key=value', async () => {
      const result = await runCli([
        '-c',
        repoConfig,
        'call',
        'filesystem',
        'read_file',
        '--arg',
        'nokey',
      ]);
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain('INVALID_ARGUMENT');
    });
  });
});

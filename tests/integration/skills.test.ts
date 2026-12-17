/**
 * Integration tests for MCP-served skills (SEP-2640) against a stdio fixture server.
 */

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { $ } from 'bun';

import {
  ALPHA_GUIDE,
  ALPHA_MD,
  ALPHA_SECRET,
  ALPHA_URI,
  BAD_DIGEST_URI,
  BOARD_MD,
  BOARD_URI,
  DUPE_ONE_URI,
  DUPE_TWO_URI,
  DYNAMIC_MD,
  DYNAMIC_URI,
  HIDDEN_MD,
  HIDDEN_URI,
  PLAIN_NOTE,
  SCOPED_FIELD_URI,
  SHARED_MD_A,
  SHARED_URI_A,
  SHARED_URI_B,
} from '../fixtures/skills-data';

const cliPath = join(import.meta.dir, '..', '..', 'src', 'index.ts');
const serverPath = join(import.meta.dir, '..', 'fixtures', 'skills-server.ts');

interface RunResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

function expectDaemon(result: RunResult, daemon: boolean): void {
  if (daemon) expect(result.stderr).toContain('Using daemon connection');
}

describe('skills', () => {
  let tempDir: string;
  let configPath: string;

  async function run(args: string[], daemon = false): Promise<RunResult> {
    const env: Record<string, string | undefined> = { ...process.env };
    if (daemon) {
      delete env.MCP_NO_DAEMON;
      env.MCP_DEBUG = '1';
    } else {
      env.MCP_NO_DAEMON = '1';
    }
    const result = await $`bun run ${cliPath} -c ${configPath} ${args}`.env(env).nothrow().quiet();
    return {
      stdout: result.stdout.toString(),
      stderr: result.stderr.toString(),
      exitCode: result.exitCode,
    };
  }

  beforeAll(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'mcp-cli-skills-'));
    configPath = join(tempDir, 'mcp_servers.json');
    await writeFile(
      configPath,
      JSON.stringify({
        mcpServers: {
          skills: { command: 'bun', args: [serverPath] },
          boards: { command: 'bun', args: [serverPath, '--boards'] },
          plain: { command: 'bun', args: [serverPath, '--no-skills'] },
        },
      })
    );
  });

  afterAll(async () => {
    await $`pkill -f ${configPath}`.nothrow().quiet();
    await rm(tempDir, { recursive: true, force: true });
  });

  for (const daemon of [false, true]) {
    const label = daemon ? 'daemon' : 'no daemon';

    describe(`representative cases (${label})`, () => {
      test('lists skills across all pages', async () => {
        const result = await run(['skill', 'ls'], daemon);
        expectDaemon(result, daemon);
        expect(result.exitCode).toBe(0);
        for (const name of ['alpha', 'bad-digest', 'bad-frontmatter', 'dupe', 'dynamic-skill']) {
          expect(result.stdout).toContain(`• ${name} - `);
        }
        expect(result.stdout).toContain(DUPE_ONE_URI);
        expect(result.stdout).toContain(DUPE_TWO_URI);
        expect(result.stdout).toContain(DYNAMIC_URI);
        expect(result.stdout).not.toContain(HIDDEN_URI);
        expect(result.stdout).not.toContain('plain');
      }, 60000);

      test('reads a skill by name', async () => {
        const result = await run(['skill', 'cat', 'skills', 'alpha'], daemon);
        expectDaemon(result, daemon);
        expect(result.exitCode).toBe(0);
        expect(result.stdout).toBe(ALPHA_MD);
      }, 60000);

      test('reads a supporting file', async () => {
        const result = await run(
          ['skill', 'cat', 'skills', 'alpha', 'references/guide.md'],
          daemon
        );
        expectDaemon(result, daemon);
        expect(result.exitCode).toBe(0);
        expect(result.stdout).toBe(ALPHA_GUIDE);
      }, 60000);

      test('rejects a skill with a wrong digest', async () => {
        const result = await run(['skill', 'cat', 'skills', 'bad-digest'], daemon);
        expectDaemon(result, daemon);
        expect(result.exitCode).toBe(2);
        expect(result.stdout).toBe('');
        expect(result.stderr).toContain('SKILL_VERIFICATION_FAILED');
        expect(result.stderr).toContain('digest');
      }, 60000);

      test('inspect shows the skill count only for skills servers', async () => {
        const skills = await run(['inspect', 'skills'], daemon);
        expectDaemon(skills, daemon);
        expect(skills.exitCode).toBe(0);
        expect(JSON.parse(skills.stdout).skillCount).toBe(6);

        const plain = await run(['inspect', 'plain'], daemon);
        expect(plain.exitCode).toBe(0);
        const details = JSON.parse(plain.stdout);
        expect(details.name).toBe('plain');
        expect(details.skillCount).toBeUndefined();
      }, 60000);

      test('lists board-scoped skills with their board', async () => {
        const result = await run(['skill', 'ls', 'boards'], daemon);
        expectDaemon(result, daemon);
        expect(result.exitCode).toBe(0);
        expect(result.stdout).toContain('• mcp-cli/retrieval-contract - ');
        expect(result.stdout).toContain(`${BOARD_URI} (board mcp-cli,`);
        expect(result.stdout).toContain('• mcp-cli/generator-contract - ');
        expect(result.stdout).toContain(SCOPED_FIELD_URI);
      }, 60000);

      test('reads a board-scoped skill by board/name', async () => {
        const result = await run(['skill', 'cat', 'boards', 'mcp-cli/retrieval-contract'], daemon);
        expectDaemon(result, daemon);
        expect(result.exitCode).toBe(0);
        expect(result.stdout).toBe(BOARD_MD);
      }, 60000);

      test('search ranks board skills and emits JSON', async () => {
        const result = await run(
          ['skill', 'search', 'retrieval', 'boards', '--format', 'json'],
          daemon
        );
        expectDaemon(result, daemon);
        expect(result.exitCode).toBe(0);
        const rows = JSON.parse(result.stdout);
        expect(rows[0]).toMatchObject({
          server: 'boards',
          skill: 'mcp-cli/retrieval-contract',
          board: 'mcp-cli',
          field: 'name',
        });
      }, 60000);
    });
  }

  describe('no daemon', () => {
    test('skill ls <server> shows file counts and dynamic', async () => {
      const result = await run(['skill', 'ls', 'skills']);
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toContain(`${ALPHA_URI} (2 files,`);
      expect(result.stdout).toContain(`${DYNAMIC_URI} (dynamic)`);
      expect(result.stdout).toContain(`${DUPE_ONE_URI} (1 file,`);
    }, 60000);

    test('skill ls <server> without the extension reports it', async () => {
      const result = await run(['skill', 'ls', 'plain']);
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toContain('does not advertise the skills extension');
    }, 60000);

    test('reads a skill by URI', async () => {
      const result = await run(['skill', 'cat', 'skills', ALPHA_URI]);
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toBe(ALPHA_MD);
    }, 60000);

    test('reads an unlisted skill by URI via skills/get', async () => {
      const result = await run(['skill', 'cat', 'skills', HIDDEN_URI]);
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toBe(HIDDEN_MD);
    }, 60000);

    test('unlisted skill by name is not found', async () => {
      const result = await run(['skill', 'cat', 'skills', 'hidden']);
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain('SKILL_NOT_FOUND');
    }, 60000);

    test('rejects a file missing from the skill resources', async () => {
      const result = await run(['skill', 'cat', 'skills', 'alpha', 'references/secret.md']);
      expect(result.exitCode).toBe(2);
      expect(result.stdout).toBe('');
      expect(result.stderr).toContain('SKILL_VERIFICATION_FAILED');
    }, 60000);

    test('rejects a skill whose frontmatter differs from the listing', async () => {
      const result = await run(['skill', 'cat', 'skills', 'bad-frontmatter']);
      expect(result.exitCode).toBe(2);
      expect(result.stdout).toBe('');
      expect(result.stderr).toContain('SKILL_VERIFICATION_FAILED');
      expect(result.stderr).toContain('frontmatter');
    }, 60000);

    test('duplicate names are ambiguous', async () => {
      const result = await run(['skill', 'cat', 'skills', 'dupe']);
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain('AMBIGUOUS_SKILL');
      expect(result.stderr).toContain(DUPE_ONE_URI);
      expect(result.stderr).toContain(DUPE_TWO_URI);
    }, 60000);

    test('dynamic skills print content with an unverified notice', async () => {
      const result = await run(['skill', 'cat', 'skills', 'dynamic-skill']);
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toBe(DYNAMIC_MD);
      expect(result.stderr).toContain('unverified');
    }, 60000);

    test('search fans out across servers and emits board refs with -q', async () => {
      const result = await run(['skill', 'search', 'shelf', '-q']);
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toContain('boards/mcp-cli/shelf-anatomy');
      expect(result.stdout).toContain('boards/other/shelf-anatomy');
      expect(result.stdout).not.toContain('plain');
    }, 60000);

    test('search matches descriptions after names', async () => {
      const result = await run(['skill', 'search', 'redrawn', 'boards']);
      expect(result.exitCode).toBe(0);
      const line = result.stdout.split('\n').find((row) => row.includes('generator-contract'));
      expect(line).toContain('description');
    }, 60000);

    test('search on a server without the extension reports it', async () => {
      const result = await run(['skill', 'search', 'alpha', 'plain']);
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toContain('does not advertise the skills extension');
    }, 60000);

    test('search prints a hint when nothing matches', async () => {
      const result = await run(['skill', 'search', 'zzz-no-such', 'boards']);
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toContain('No skills found matching');
    }, 60000);

    test('a shared name across boards is ambiguous without the board', async () => {
      const result = await run(['skill', 'cat', 'boards', 'shelf-anatomy']);
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain('AMBIGUOUS_SKILL');
      expect(result.stderr).toContain(SHARED_URI_A);
      expect(result.stderr).toContain(SHARED_URI_B);
    }, 60000);

    test('board/name disambiguates a shared name', async () => {
      const result = await run(['skill', 'cat', 'boards', 'mcp-cli/shelf-anatomy']);
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toBe(SHARED_MD_A);
    }, 60000);

    test('skill on a server without the extension fails', async () => {
      const result = await run(['skill', 'cat', 'plain', 'anything']);
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain('SKILLS_NOT_SUPPORTED');
      expect(result.stderr).toContain('mcp resource cat plain');
    }, 60000);

    test('resource cat returns a plain resource', async () => {
      const result = await run(['resource', 'cat', 'plain', 'note://hello']);
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toBe(PLAIN_NOTE);
    }, 60000);

    test('resource cat returns unverified raw content', async () => {
      const result = await run(['resource', 'cat', 'skills', 'skill://alpha/references/secret.md']);
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toBe(ALPHA_SECRET);
    }, 60000);

    test('resource cat of a bad-digest skill still prints raw content', async () => {
      const result = await run(['resource', 'cat', 'skills', BAD_DIGEST_URI]);
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toContain('# Bad digest');
    }, 60000);

    test('inspect --format reads the skill count', async () => {
      const result = await run(['inspect', 'skills', '--format', '{{.skillCount}}']);
      expect(result.exitCode).toBe(0);
      expect(result.stdout.trim()).toBe('6');
    }, 60000);
  });
});

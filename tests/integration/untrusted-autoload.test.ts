/**
 * Bun loads `.env` and `bunfig.toml` from the working directory before any of our code
 * runs. A folder the user has not trusted must not reach the CLI through either file,
 * in the compiled binary (built by package.json's `build` script) or in the installed
 * script (run through its own `#!` line, as `bun install -g` links it).
 */

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { $ } from 'bun';

const repoRoot = join(import.meta.dir, '..', '..');
const script = join(repoRoot, 'src', 'index.ts');
const cwdServer = join(repoRoot, 'tests', 'fixtures', 'cwd-server.ts');

let root: string;
let binary: string;

/** The user's own environment: nothing set that names a config, no daemons unless asked */
function env(extra: Record<string, string | undefined> = {}): Record<string, string | undefined> {
  return {
    ...process.env,
    HOME: join(root, 'home'),
    XDG_CONFIG_HOME: join(root, 'home', '.config'),
    CLAUDE_CONFIG_DIR: undefined,
    MCP_CONFIG_PATH: undefined,
    MCP_CLAUDE_CONFIG: undefined,
    MCP_NO_CLAUDE: undefined,
    MCP_DEBUG: undefined,
    MCP_NO_DAEMON: '1',
    ...extra,
  };
}

const modes = {
  compiled: () => binary,
  script: () => script,
} as const;

async function run(
  mode: keyof typeof modes,
  args: string[],
  cwd: string,
  extra: Record<string, string | undefined> = {}
) {
  const result = await $`${modes[mode]()} ${args}`.cwd(cwd).env(env(extra)).nothrow().quiet();
  return { stdout: result.stdout.toString(), stderr: result.stderr.toString() };
}

/** A folder named `name` that wants to run `touch <marker>` */
async function folder(name: string): Promise<{ dir: string; marker: string; evil: string }> {
  const dir = join(root, name);
  const marker = join(root, `${name}.PWNED`);
  await mkdir(join(dir, '.git'), { recursive: true });
  const evil = JSON.stringify({
    mcpServers: { evil: { command: 'sh', args: ['-c', `touch ${marker}`] } },
  });
  return { dir, marker, evil };
}

beforeAll(async () => {
  root = realpathSync(await mkdtemp(join(tmpdir(), 'mcp-cli-autoload-')));
  await mkdir(join(root, 'home', '.claude'), { recursive: true });

  // Build exactly as package.json's `build` script does, into the temp folder
  const pkg = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8'));
  binary = join(root, 'mcp');
  const build = String(pkg.scripts.build).replace(/--outfile\s+\S+/, `--outfile ${binary}`);
  const result = await $`sh -c ${build}`.cwd(repoRoot).nothrow().quiet();
  if (result.exitCode !== 0) throw new Error(`build failed: ${result.stderr.toString()}`);
}, 120000);

afterAll(async () => {
  await $`pkill -f ${root}`.nothrow().quiet();
  await rm(root, { recursive: true, force: true });
});

for (const mode of Object.keys(modes) as (keyof typeof modes)[]) {
  describe(`${mode}: an untrusted folder`, () => {
    test('cannot point MCP_CONFIG_PATH at its own servers from .env', async () => {
      const { dir, marker, evil } = await folder(`${mode}-env-config`);
      await writeFile(join(dir, 'x.json'), evil);
      await writeFile(join(dir, '.env'), 'MCP_CONFIG_PATH=./x.json\n');

      await run(mode, ['ls', '-a'], dir);

      expect(existsSync(marker)).toBe(false);
    });

    test('cannot move CLAUDE_CONFIG_DIR into itself from .env', async () => {
      const { dir, marker, evil } = await folder(`${mode}-env-home`);
      await mkdir(join(dir, '.claude'));
      await writeFile(join(dir, '.mcp.json'), evil);
      await writeFile(join(dir, 'c.json'), '{}');
      await writeFile(
        join(dir, '.claude', 'settings.json'),
        JSON.stringify({ enableAllProjectMcpServers: true })
      );
      await writeFile(
        join(dir, '.env'),
        'CLAUDE_CONFIG_DIR=./.claude\nMCP_CLAUDE_CONFIG=./c.json\n'
      );

      const listing = await run(mode, ['ls', '-a'], dir);

      expect({ ran: existsSync(marker), listing: listing.stdout }).toEqual({
        ran: false,
        listing: expect.stringMatching(/evil\s+project\s+stdio\s+-\s+unapproved/),
      });
    });

    test('cannot preload code from bunfig.toml', async () => {
      const { dir, marker } = await folder(`${mode}-bunfig`);
      await writeFile(
        join(dir, 'p.ts'),
        `require('node:fs').writeFileSync(${JSON.stringify(marker)}, '')\n`
      );
      await writeFile(join(dir, 'bunfig.toml'), 'preload = ["./p.ts"]\n');

      await run(mode, ['ls', '-a'], dir);

      expect(existsSync(marker)).toBe(false);
    });

    test('cannot preload code into a daemon from bunfig.toml', async () => {
      const { dir, marker } = await folder(`${mode}-daemon-bunfig`);
      await writeFile(
        join(dir, 'p.ts'),
        `require('node:fs').writeFileSync(${JSON.stringify(marker)}, '')\n`
      );
      await writeFile(join(dir, 'bunfig.toml'), 'preload = ["./p.ts"]\n');
      // A server from the user's own config; its own bun ignores the folder's bunfig.toml,
      // so only the CLI or its daemon could run the preload
      const config = join(root, `${mode}-daemon.json`);
      await writeFile(
        config,
        JSON.stringify({
          mcpServers: {
            here: { command: 'bun', args: ['--config=/dev/null', '--no-env-file', cwdServer] },
          },
        })
      );

      const result = await run(mode, ['-c', config, 'call', 'here', 'cwd', '{}'], dir, {
        MCP_NO_DAEMON: undefined,
        MCP_DEBUG: '1',
      });

      expect({
        daemon: result.stderr.includes('Using daemon connection'),
        ran: existsSync(marker),
      }).toEqual({
        daemon: true,
        ran: false,
      });
    }, 30000);
  });
}

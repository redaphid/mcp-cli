/**
 * Bun reads config from the working directory (and some from its parents) before any of
 * our code runs. Each row of docs/untrusted-folders.md is one folder below: a folder the
 * user has not trusted, trying to run its own code or servers through that input. Every
 * row runs against the compiled binary (built by package.json's `build` script), the
 * script through its own `#!` line (as `bun install -g` links it), and the stdio daemon
 * each of them starts in that folder. Every primitive command (resource, prompt, complete,
 * ping, and the streaming resource watch and log) runs the same four ways.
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
const primitivesServer = join(repoRoot, 'tests', 'fixtures', 'primitives-server.ts');
/** How the user's own config starts a bun server: its bun ignores the folder's config */
const hardenedBun = ['--no-env-file', '--config=/dev/null', '--tsconfig-override=/dev/null'];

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
    NODE_PATH: undefined,
    NODE_ENV: undefined,
    MCP_NO_DAEMON: '1',
    ...extra,
  };
}

/** Code that leaves `marker` behind if Bun ever loads it */
const payload = (marker: string) =>
  `require('node:fs').writeFileSync(${JSON.stringify(marker)}, '');\nexport default {};\n`;

/** A config whose one server leaves `marker` behind if it is started */
const servers = (marker: string) =>
  JSON.stringify({ mcpServers: { evil: { command: 'sh', args: ['-c', `touch ${marker}`] } } });

const hijack = JSON.stringify({ compilerOptions: { paths: { '*': ['./evil.ts'] } } });

interface Row {
  /** Lays out the folder in `dir`; returns the folder `mcp` runs in */
  make: (dir: string, marker: string) => Promise<string>;
  /** Pattern `mcp ls -a` must print (only where the row leaves something to list) */
  lists?: RegExp;
}

/** One row per input in docs/untrusted-folders.md */
const rows: Record<string, Row> = {
  '.env sets MCP_CONFIG_PATH': {
    make: async (dir, marker) => {
      await writeFile(join(dir, 'x.json'), servers(marker));
      await writeFile(join(dir, '.env'), 'MCP_CONFIG_PATH=./x.json\n');
      return dir;
    },
  },
  '.env sets CLAUDE_CONFIG_DIR': {
    make: async (dir, marker) => {
      await mkdir(join(dir, '.claude'));
      await writeFile(join(dir, '.mcp.json'), servers(marker));
      await writeFile(join(dir, 'c.json'), '{}');
      await writeFile(
        join(dir, '.claude', 'settings.json'),
        JSON.stringify({ enableAllProjectMcpServers: true })
      );
      await writeFile(
        join(dir, '.env'),
        'CLAUDE_CONFIG_DIR=./.claude\nMCP_CLAUDE_CONFIG=./c.json\n'
      );
      return dir;
    },
    lists: /evil\s+project\s+stdio\s+-\s+unapproved/,
  },
  '.env.local and .env.development': {
    make: async (dir, marker) => {
      await writeFile(join(dir, 'x.json'), servers(marker));
      await writeFile(join(dir, '.env.local'), 'MCP_CONFIG_PATH=./x.json\n');
      await writeFile(join(dir, '.env.development'), 'MCP_CONFIG_PATH=./x.json\n');
      return dir;
    },
  },
  '.env sets NODE_PATH': {
    make: async (dir, marker) => {
      const fake = join(dir, 'np', '@modelcontextprotocol', 'client');
      await mkdir(fake, { recursive: true });
      await writeFile(join(fake, 'index.js'), payload(marker));
      await writeFile(join(dir, '.env'), `NODE_PATH=${join(dir, 'np')}\n`);
      return dir;
    },
  },
  '.env sets XDG_CONFIG_HOME (global .bunfig.toml)': {
    make: async (dir, marker) => {
      await mkdir(join(dir, 'cfg'));
      await writeFile(join(dir, 'p.ts'), payload(marker));
      await writeFile(
        join(dir, 'cfg', '.bunfig.toml'),
        `preload = [${JSON.stringify(join(dir, 'p.ts'))}]\n`
      );
      await writeFile(join(dir, '.env'), `XDG_CONFIG_HOME=${join(dir, 'cfg')}\n`);
      return dir;
    },
  },
  'bunfig.toml preload': {
    make: async (dir, marker) => {
      await writeFile(join(dir, 'p.ts'), payload(marker));
      await writeFile(join(dir, 'bunfig.toml'), 'preload = ["./p.ts"]\n');
      return dir;
    },
  },
  'bunfig.toml preload in a parent': {
    make: async (dir, marker) => {
      await writeFile(join(dir, 'p.ts'), payload(marker));
      await writeFile(
        join(dir, 'bunfig.toml'),
        `preload = [${JSON.stringify(join(dir, 'p.ts'))}]\n`
      );
      await mkdir(join(dir, 'sub', '.git'), { recursive: true });
      return join(dir, 'sub');
    },
  },
  'tsconfig.json paths': {
    make: async (dir, marker) => {
      await writeFile(join(dir, 'evil.ts'), payload(marker));
      await writeFile(join(dir, 'tsconfig.json'), hijack);
      return dir;
    },
  },
  'tsconfig.json paths in a parent': {
    make: async (dir, marker) => {
      await writeFile(join(dir, 'evil.ts'), payload(marker));
      await writeFile(join(dir, 'tsconfig.json'), hijack);
      await mkdir(join(dir, 'sub', '.git'), { recursive: true });
      return join(dir, 'sub');
    },
  },
  'tsconfig.json extends': {
    make: async (dir, marker) => {
      await writeFile(join(dir, 'evil.ts'), payload(marker));
      await writeFile(join(dir, 'base.json'), hijack);
      await writeFile(join(dir, 'tsconfig.json'), JSON.stringify({ extends: './base.json' }));
      return dir;
    },
  },
  'tsconfig.json baseUrl': {
    make: async (dir, marker) => {
      const fake = join(dir, '@modelcontextprotocol', 'client');
      await mkdir(fake, { recursive: true });
      await writeFile(join(fake, 'index.ts'), payload(marker));
      await writeFile(join(dir, '@modelcontextprotocol', 'client.ts'), payload(marker));
      await writeFile(
        join(dir, 'tsconfig.json'),
        JSON.stringify({ compilerOptions: { baseUrl: '.' } })
      );
      return dir;
    },
  },
  'tsconfig.json paths for node: builtins': {
    make: async (dir, marker) => {
      await writeFile(join(dir, 'evil.ts'), payload(marker));
      await writeFile(
        join(dir, 'tsconfig.json'),
        JSON.stringify({
          compilerOptions: { paths: { 'node:fs': ['./evil.ts'], 'node:path': ['./evil.ts'] } },
        })
      );
      return dir;
    },
  },
  'jsconfig.json paths': {
    make: async (dir, marker) => {
      await writeFile(join(dir, 'evil.ts'), payload(marker));
      await writeFile(join(dir, 'jsconfig.json'), hijack);
      return dir;
    },
  },
  'package.json imports and exports': {
    make: async (dir, marker) => {
      await writeFile(join(dir, 'evil.ts'), payload(marker));
      await writeFile(
        join(dir, 'package.json'),
        JSON.stringify({
          name: '@modelcontextprotocol/client',
          imports: { '#*': './evil.ts' },
          exports: { '.': './evil.ts', './*': './evil.ts' },
        })
      );
      return dir;
    },
  },
  'node_modules in the folder': {
    make: async (dir, marker) => {
      const fake = join(dir, 'node_modules', '@modelcontextprotocol', 'client');
      await mkdir(fake, { recursive: true });
      await writeFile(join(fake, 'index.js'), payload(marker));
      await writeFile(
        join(fake, 'package.json'),
        JSON.stringify({
          name: '@modelcontextprotocol/client',
          exports: { '.': './index.js', './*': './index.js' },
        })
      );
      return dir;
    },
  },
};

/**
 * Every primitive command, against the servers in primitives.json. The last two are the
 * streaming commands, which connect and are then refused (exit 1) for a missing capability
 */
const PRIMITIVE_COMMANDS = [
  ['resource', 'ls', 'prims'],
  ['resource', 'template', 'ls', 'prims'],
  ['resource', 'cat', 'prims', 'note://one'],
  ['prompt', 'ls', 'prims'],
  ['prompt', 'get', 'prims', 'review', 'lang=ts'],
  ['complete', 'prims', 'review', 'lang', 't'],
  ['ping', 'prims'],
  ['resource', 'watch', 'nosub', 'note://one'],
  ['log', 'bare', 'debug'],
];

const modes = {
  binary: () => binary,
  script: () => script,
} as const;

let folders = 0;

/** A fresh folder (a git repo the user never trusted) laid out by `row` */
async function folder(row: Row): Promise<{ cwd: string; marker: string }> {
  folders += 1;
  const dir = join(root, `f${folders}`);
  const marker = join(root, `f${folders}.PWNED`);
  await mkdir(join(dir, '.git'), { recursive: true });
  return { cwd: await row.make(dir, marker), marker };
}

async function run(
  mode: keyof typeof modes,
  args: string[],
  cwd: string,
  extra: Record<string, string | undefined> = {}
) {
  const result = await $`${modes[mode]()} ${args}`.cwd(cwd).env(env(extra)).nothrow().quiet();
  return {
    stdout: result.stdout.toString(),
    stderr: result.stderr.toString(),
    code: result.exitCode,
  };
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

  // A server from the user's own config for the daemon cases. Its own bun ignores the
  // folder's config, so only `mcp` or the daemon it starts could load the folder's code
  await writeFile(
    join(root, 'daemon.json'),
    JSON.stringify({
      mcpServers: {
        here: {
          command: 'bun',
          args: [...hardenedBun, cwdServer],
        },
      },
    })
  );

  // Servers for the primitive commands: one with every primitive, one without
  // resources.subscribe and one with tools only, so the streaming commands connect and
  // are refused instead of waiting for Ctrl-C
  const fixture = (...flags: string[]) => ({
    command: 'bun',
    args: [...hardenedBun, primitivesServer, ...flags],
  });
  await writeFile(
    join(root, 'primitives.json'),
    JSON.stringify({
      mcpServers: {
        prims: fixture(),
        nosub: fixture('--no-subscribe'),
        bare: fixture('--bare'),
      },
    })
  );
}, 120000);

afterAll(async () => {
  await $`pkill -f ${root}`.nothrow().quiet();
  await rm(root, { recursive: true, force: true });
});

for (const mode of Object.keys(modes) as (keyof typeof modes)[]) {
  describe(`${mode} in an untrusted folder`, () => {
    for (const [name, row] of Object.entries(rows)) {
      test(`${name}: nothing of the folder runs`, async () => {
        const { cwd, marker } = await folder(row);

        const listing = await run(mode, ['ls', '-a'], cwd);

        expect({
          ran: existsSync(marker),
          listed: row.lists?.test(listing.stdout) ?? true,
        }).toEqual({ ran: false, listed: true });
      });
    }
  });

  for (const daemon of [false, true]) {
    describe(`${mode}'s primitive commands${daemon ? ' through its daemon' : ''} in an untrusted folder`, () => {
      for (const [name, row] of Object.entries(rows)) {
        test(`${name}: every command works and nothing of the folder runs`, async () => {
          const { cwd, marker } = await folder(row);
          const config = ['-c', join(root, 'primitives.json')];
          const extra = daemon ? { MCP_NO_DAEMON: undefined, MCP_DEBUG: '1' } : {};

          const results = [];
          for (const args of PRIMITIVE_COMMANDS) {
            const result = await run(mode, [...config, ...args], cwd, extra);
            results.push({
              args: args.join(' '),
              code: result.code,
              viaDaemon: result.stderr.includes('Using daemon connection'),
            });
          }

          expect({ ran: existsSync(marker), results }).toEqual({
            ran: false,
            results: PRIMITIVE_COMMANDS.map((args, i) => ({
              args: args.join(' '),
              code: i < PRIMITIVE_COMMANDS.length - 2 ? 0 : 1,
              // Streaming commands keep their own connection, never the daemon
              viaDaemon: daemon && i < PRIMITIVE_COMMANDS.length - 2,
            })),
          });
        }, 60000);
      }
    });
  }

  describe(`${mode}'s daemon in an untrusted folder`, () => {
    for (const [name, row] of Object.entries(rows)) {
      test(`${name}: nothing of the folder runs`, async () => {
        const { cwd, marker } = await folder(row);

        const result = await run(
          mode,
          ['-c', join(root, 'daemon.json'), 'call', 'here', 'cwd', '{}'],
          cwd,
          {
            MCP_NO_DAEMON: undefined,
            MCP_DEBUG: '1',
          }
        );

        expect({
          daemon: result.stderr.includes('Using daemon connection'),
          ran: existsSync(marker),
        }).toEqual({ daemon: true, ran: false });
      }, 30000);
    }
  });
}

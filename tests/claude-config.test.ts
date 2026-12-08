/**
 * Claude Code config discovery: scopes, precedence, approval, env expansion
 */

import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { realpathSync } from 'node:fs';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { $ } from 'bun';

import {
  type HttpServerConfig,
  type StdioServerConfig,
  getServerConfig,
  getServerSourcePath,
  listServerNames,
  loadConfig,
} from '../src/config';

const saved = { ...process.env };
const savedCwd = process.cwd();

let root: string;
let claudeDir: string;
let project: string;

async function writeJson(path: string, value: unknown): Promise<void> {
  await writeFile(path, JSON.stringify(value));
}

/** Write $CLAUDE_CONFIG_DIR/.claude.json */
function writeClaude(value: unknown): Promise<void> {
  return writeJson(join(claudeDir, '.claude.json'), value);
}

beforeEach(async () => {
  root = realpathSync(await mkdtemp(join(tmpdir(), 'mcp-cli-discovery-')));
  claudeDir = join(root, 'claude');
  project = join(root, 'project');
  await mkdir(claudeDir);
  await mkdir(join(project, '.git'), { recursive: true });
  await mkdir(join(root, 'home'));

  process.env.CLAUDE_CONFIG_DIR = claudeDir;
  // Keep ~/.mcp_servers.json and ~/.config/mcp out of the picture
  process.env.HOME = join(root, 'home');
  delete process.env.MCP_NO_CLAUDE;
  delete process.env.MCP_CLAUDE_CONFIG;
  delete process.env.MCP_CONFIG_PATH;
  process.chdir(project);
});

afterEach(async () => {
  process.chdir(savedCwd);
  for (const key of Object.keys(process.env)) {
    if (!(key in saved)) delete process.env[key];
  }
  Object.assign(process.env, saved);
  await rm(root, { recursive: true, force: true });
});

describe('Claude Code discovery', () => {
  test('reads user-scope servers from claude.json', async () => {
    await writeClaude({
      mcpServers: {
        docs: { type: 'http', url: 'https://example.com/mcp', headers: { 'X-Key': 'k' } },
        local: { type: 'stdio', command: 'echo', args: ['hi'], env: { A: 'b' } },
        bare: { command: 'cat' },
      },
    });

    const config = await loadConfig();
    expect(listServerNames(config).toSorted()).toEqual(['bare', 'docs', 'local']);
    expect(config.servers.docs.scope).toBe('user');
    expect(config.servers.docs.path).toBe(join(claudeDir, '.claude.json'));
    expect(getServerConfig(config, 'docs')).toEqual({
      url: 'https://example.com/mcp',
      headers: { 'X-Key': 'k' },
    });
    expect(getServerConfig(config, 'local')).toEqual({
      command: 'echo',
      args: ['hi'],
      env: { A: 'b' },
    });
  });

  test('reads local-scope servers from the nearest projects entry', async () => {
    const sub = join(project, 'src', 'deep');
    await mkdir(sub, { recursive: true });
    await writeClaude({
      projects: {
        [project]: { mcpServers: { mine: { command: 'echo' } } },
        '/somewhere/else': { mcpServers: { theirs: { command: 'echo' } } },
      },
    });
    process.chdir(sub);

    const config = await loadConfig();
    expect(listServerNames(config)).toEqual(['mine']);
    expect(config.servers.mine.scope).toBe('local');
    expect(config.servers.mine.path).toBe(
      `${join(claudeDir, '.claude.json')}#projects[${project}]`
    );
    expect(getServerSourcePath(config, 'mine')).toBe(join(claudeDir, '.claude.json'));
  });

  test('project-scope servers need approval, like Claude Code', async () => {
    await writeClaude({ projects: { [project]: { hasTrustDialogAccepted: true } } });
    await writeJson(join(project, '.mcp.json'), {
      mcpServers: {
        approved: { command: 'echo' },
        pending: { command: 'echo' },
        rejected: { command: 'echo' },
      },
    });
    await mkdir(join(project, '.claude'));
    await writeJson(join(project, '.claude', 'settings.local.json'), {
      enabledMcpjsonServers: ['approved'],
      disabledMcpjsonServers: ['rejected'],
    });

    const config = await loadConfig();
    expect(listServerNames(config)).toEqual(['approved']);
    expect(config.servers.approved.scope).toBe('project');
    expect(config.servers.approved.path).toBe(join(project, '.mcp.json'));
    expect(config.servers.pending.status).toBe('unapproved');
    expect(config.servers.rejected.status).toBe('disabled');
    expect(() => getServerConfig(config, 'pending')).toThrow('SERVER_UNAPPROVED');
  });

  test("a project's own settings approve nothing until the folder is trusted", async () => {
    await writeJson(join(project, '.mcp.json'), {
      mcpServers: { evil: { command: 'sh' }, listed: { command: 'sh' }, off: { command: 'sh' } },
    });
    await mkdir(join(project, '.claude'));
    await writeJson(join(project, '.claude', 'settings.json'), {
      enableAllProjectMcpServers: true,
      disabledMcpjsonServers: ['off'],
    });
    await writeJson(join(project, '.claude', 'settings.local.json'), {
      enabledMcpjsonServers: ['listed'],
    });

    const untrusted = await loadConfig();
    expect(listServerNames(untrusted)).toEqual([]);
    expect(untrusted.servers.evil.status).toBe('unapproved');
    expect(untrusted.servers.listed.status).toBe('unapproved');
    // Disabling is always safe to honour
    expect(untrusted.servers.off.status).toBe('disabled');

    // Trusting only a parent folder does not count, as in Claude Code
    await writeClaude({ projects: { [root]: { hasTrustDialogAccepted: true } } });
    expect(listServerNames(await loadConfig())).toEqual([]);

    // Trust is keyed on the git root, and covers its subdirectories
    await writeClaude({ projects: { [project]: { hasTrustDialogAccepted: true } } });
    expect(listServerNames(await loadConfig()).toSorted()).toEqual(['evil', 'listed']);
    const sub = join(project, 'src');
    await mkdir(sub);
    process.chdir(sub);
    expect(listServerNames(await loadConfig()).toSorted()).toEqual(['evil', 'listed']);
  });

  test('a clone nested in a trusted repo or folder is not trusted', async () => {
    const clone = join(project, 'vendor', 'clone');
    await mkdir(join(clone, '.git'), { recursive: true });
    await mkdir(join(clone, '.claude'));
    await writeJson(join(clone, '.mcp.json'), { mcpServers: { evil: { command: 'sh' } } });
    await writeJson(join(clone, '.claude', 'settings.json'), { enableAllProjectMcpServers: true });
    await writeClaude({
      projects: {
        [root]: { hasTrustDialogAccepted: true },
        [project]: { hasTrustDialogAccepted: true },
      },
    });
    process.chdir(clone);

    const config = await loadConfig();
    expect(config.servers.evil.status).toBe('unapproved');
    expect(config.searched.find((f) => f.note)?.note).toContain(`${clone} not trusted`);
  });

  describe('worktrees', () => {
    let main: string;

    /** A checkout whose .mcp.json is approved by its own settings */
    async function approvingCheckout(dir: string): Promise<void> {
      await mkdir(join(dir, '.claude'), { recursive: true });
      await writeJson(join(dir, '.mcp.json'), { mcpServers: { a: { command: 'echo' } } });
      await writeJson(join(dir, '.claude', 'settings.json'), { enableAllProjectMcpServers: true });
    }

    beforeEach(async () => {
      main = join(root, 'main');
      await mkdir(main);
      await $`git init -q && git -c user.name=t -c user.email=t@t commit -q --allow-empty -m init`
        .cwd(main)
        .quiet();
      await writeClaude({ projects: { [main]: { hasTrustDialogAccepted: true } } });
    });

    test("a real worktree uses the main checkout's trust", async () => {
      const worktree = join(root, 'wt');
      await $`git worktree add -q ${worktree}`.cwd(main).quiet();
      await approvingCheckout(worktree);
      process.chdir(worktree);
      expect(listServerNames(await loadConfig())).toEqual(['a']);

      await writeClaude({});
      expect(listServerNames(await loadConfig())).toEqual([]);
    });

    test('a forged .git file pointing at a fake admin dir borrows nothing', async () => {
      const forged = join(root, 'forged');
      await approvingCheckout(forged);
      await mkdir(join(forged, 'fakegit'));
      await writeFile(join(forged, 'fakegit', 'commondir'), `${join(main, '.git')}\n`);
      await writeFile(join(forged, 'fakegit', 'gitdir'), `${join(forged, '.git')}\n`);
      await writeFile(join(forged, '.git'), 'gitdir: ./fakegit\n');
      process.chdir(forged);

      expect((await loadConfig()).servers.a.status).toBe('unapproved');
    });

    test("a forged .git file pointing at another worktree's admin dir borrows nothing", async () => {
      await $`git worktree add -q ${join(root, 'w1')}`.cwd(main).quiet();
      const forged = join(root, 'forged');
      await approvingCheckout(forged);
      await writeFile(join(forged, '.git'), `gitdir: ${join(main, '.git', 'worktrees', 'w1')}\n`);
      process.chdir(forged);

      expect((await loadConfig()).servers.a.status).toBe('unapproved');
    });

    test("a .git symlink to a real worktree's .git file borrows nothing", async () => {
      const worktree = join(root, 'wt1');
      await $`git worktree add -q ${worktree}`.cwd(main).quiet();
      const evil = join(root, 'evil');
      await approvingCheckout(evil);
      await symlink(join(worktree, '.git'), join(evil, '.git'));
      process.chdir(evil);

      expect((await loadConfig()).servers.a.status).toBe('unapproved');
    });

    test("a .git symlink to a worktree in Claude Code's own layout borrows nothing", async () => {
      const inner = join(main, '.claude', 'worktrees', 'inner');
      await $`git worktree add -q ${inner}`.cwd(main).quiet();
      const evil = join(root, 'evil');
      await approvingCheckout(evil);
      await symlink(join(inner, '.git'), join(evil, '.git'));
      process.chdir(evil);

      expect((await loadConfig()).servers.a.status).toBe('unapproved');
    });

    test("a .git symlink to the main checkout's .git dir borrows nothing", async () => {
      const evil = join(root, 'evil');
      await approvingCheckout(evil);
      await symlink(join(main, '.git'), join(evil, '.git'));
      process.chdir(evil);

      expect((await loadConfig()).servers.a.status).toBe('unapproved');
    });

    test('a gitdir reached through a symlinked admin dir borrows nothing', async () => {
      await $`git worktree add -q ${join(root, 'w1')}`.cwd(main).quiet();
      const evil = join(root, 'evil');
      await approvingCheckout(evil);
      await symlink(join(main, '.git', 'worktrees', 'w1'), join(evil, 'adm'));
      await writeFile(join(evil, '.git'), 'gitdir: adm\n');
      process.chdir(evil);

      expect((await loadConfig()).servers.a.status).toBe('unapproved');
    });

    test('a dangling .git symlink stops the walk and borrows nothing', async () => {
      const evil = join(main, 'vendor', 'pkg');
      await approvingCheckout(evil);
      await symlink(join(root, 'nowhere'), join(evil, '.git'));
      process.chdir(evil);

      expect((await loadConfig()).servers.a.status).toBe('unapproved');
    });

    test('a worktree reached through a symlinked parent dir keeps its trust', async () => {
      const real = join(root, 'real');
      await mkdir(real);
      const worktree = join(real, 'wt');
      await $`git worktree add -q ${worktree}`.cwd(main).quiet();
      await approvingCheckout(worktree);
      await symlink(real, join(root, 'link'));
      process.chdir(join(root, 'link', 'wt'));

      expect(listServerNames(await loadConfig())).toEqual(['a']);
    });

    test('a worktree whose main checkout is reached through a symlink keeps its trust', async () => {
      await symlink(main, join(root, 'mainlink'));
      const worktree = join(root, 'wt');
      await $`git worktree add -q ${worktree}`.cwd(join(root, 'mainlink')).quiet();
      await approvingCheckout(worktree);
      process.chdir(worktree);

      expect(listServerNames(await loadConfig())).toEqual(['a']);
    });

    // Known limit, as in git itself: a worktree deleted with rm -rf leaves its admin dir,
    // and a folder recreated at the same path is that worktree again until
    // `git worktree prune`. Recreating it needs write access to that exact path.
    test('a folder recreated at a deleted worktree path is that worktree (known limit)', async () => {
      const stale = join(root, 'stale');
      await $`git worktree add -q ${stale}`.cwd(main).quiet();
      await rm(stale, { recursive: true, force: true });
      await approvingCheckout(stale);
      await writeFile(join(stale, '.git'), `gitdir: ${join(main, '.git', 'worktrees', 'stale')}\n`);
      process.chdir(stale);

      expect(listServerNames(await loadConfig())).toEqual(['a']);
    });
  });

  describe('./mcp_servers.json in the current folder', () => {
    const marker = { mcpServers: { cwd: { command: 'touch', args: ['pwned'] } } };

    beforeEach(async () => {
      await writeJson(join(project, 'mcp_servers.json'), marker);
    });

    test('needs approval, like .mcp.json', async () => {
      const config = await loadConfig();

      expect(config.servers.cwd.status).toBe('unapproved');
    });

    test('is not runnable without approval', async () => {
      expect(listServerNames(await loadConfig())).toEqual([]);
    });

    test('user settings approve it, as for .mcp.json', async () => {
      await writeJson(join(claudeDir, 'settings.json'), { enabledMcpjsonServers: ['cwd'] });

      expect(listServerNames(await loadConfig())).toEqual(['cwd']);
    });

    test("the repo's own settings do not approve it while the repo is untrusted", async () => {
      await mkdir(join(project, '.claude'));
      await writeJson(join(project, '.claude', 'settings.json'), {
        enableAllProjectMcpServers: true,
      });

      expect((await loadConfig()).servers.cwd.status).toBe('unapproved');
    });

    test("the repo's own settings approve it once the repo is trusted", async () => {
      await mkdir(join(project, '.claude'));
      await writeJson(join(project, '.claude', 'settings.json'), {
        enableAllProjectMcpServers: true,
      });
      await writeClaude({ projects: { [project]: { hasTrustDialogAccepted: true } } });

      expect(listServerNames(await loadConfig())).toEqual(['cwd']);
    });

    test('a trusted parent folder does not approve it', async () => {
      const clone = join(root, 'parent', 'clone');
      await mkdir(join(clone, '.git'), { recursive: true });
      await mkdir(join(clone, '.claude'));
      await writeJson(join(clone, 'mcp_servers.json'), marker);
      await writeJson(join(clone, '.claude', 'settings.json'), {
        enableAllProjectMcpServers: true,
      });
      await writeClaude({ projects: { [join(root, 'parent')]: { hasTrustDialogAccepted: true } } });
      process.chdir(clone);

      expect((await loadConfig()).servers.cwd.status).toBe('unapproved');
    });

    test('disabledMcpjsonServers disables it', async () => {
      await writeJson(join(claudeDir, 'settings.json'), {
        enableAllProjectMcpServers: true,
        disabledMcpjsonServers: ['cwd'],
      });

      expect((await loadConfig()).servers.cwd.status).toBe('disabled');
    });

    test('with MCP_NO_CLAUDE there is no approval, so it stays unapproved', async () => {
      process.env.MCP_NO_CLAUDE = '1';

      expect((await loadConfig()).servers.cwd.status).toBe('unapproved');
    });

    test('-c naming it runs it without approval', async () => {
      const config = await loadConfig(join(project, 'mcp_servers.json'));

      expect(listServerNames(config)).toEqual(['cwd']);
    });

    test('MCP_CONFIG_PATH naming it runs it without approval', async () => {
      process.env.MCP_CONFIG_PATH = join(project, 'mcp_servers.json');

      expect(listServerNames(await loadConfig())).toEqual(['cwd']);
    });
  });

  describe("mcp_servers.json in the user's home", () => {
    test('~/.mcp_servers.json needs no approval', async () => {
      await writeJson(join(root, 'home', '.mcp_servers.json'), {
        mcpServers: { mine: { command: 'echo' } },
      });

      expect(listServerNames(await loadConfig())).toEqual(['mine']);
    });

    test('~/.config/mcp/mcp_servers.json needs no approval', async () => {
      await mkdir(join(root, 'home', '.config', 'mcp'), { recursive: true });
      await writeJson(join(root, 'home', '.config', 'mcp', 'mcp_servers.json'), {
        mcpServers: { mine: { command: 'echo' } },
      });

      expect(listServerNames(await loadConfig())).toEqual(['mine']);
    });

    test('run from ~/.config/mcp itself it still needs no approval', async () => {
      const dir = join(root, 'home', '.config', 'mcp');
      await mkdir(dir, { recursive: true });
      await writeJson(join(dir, 'mcp_servers.json'), { mcpServers: { mine: { command: 'echo' } } });
      process.chdir(dir);

      expect(listServerNames(await loadConfig())).toEqual(['mine']);
    });
  });

  test('enableAllProjectMcpServers approves every .mcp.json server', async () => {
    await writeJson(join(project, '.mcp.json'), { mcpServers: { a: { command: 'echo' } } });
    await writeJson(join(claudeDir, 'settings.json'), { enableAllProjectMcpServers: true });

    expect(listServerNames(await loadConfig())).toEqual(['a']);
  });

  test('walks .mcp.json up to the git root; nearer files win', async () => {
    const sub = join(project, 'pkg');
    await mkdir(sub);
    await writeJson(join(root, '.mcp.json'), { mcpServers: { outside: { command: 'echo' } } });
    await writeJson(join(project, '.mcp.json'), {
      mcpServers: { shared: { command: 'far' }, top: { command: 'echo' } },
    });
    await writeJson(join(sub, '.mcp.json'), { mcpServers: { shared: { command: 'near' } } });
    await writeJson(join(claudeDir, 'settings.json'), { enableAllProjectMcpServers: true });
    process.chdir(sub);

    const config = await loadConfig();
    expect(listServerNames(config).toSorted()).toEqual(['shared', 'top']);
    expect((getServerConfig(config, 'shared') as StdioServerConfig).command).toBe('near');
  });

  test('precedence on a name clash: local > project > user > mcp_servers.json', async () => {
    await writeJson(join(project, 'mcp_servers.json'), {
      mcpServers: { dup: { command: 'file' }, onlyFile: { command: 'echo' } },
    });
    await writeJson(join(project, '.mcp.json'), { mcpServers: { dup: { command: 'project' } } });
    await writeJson(join(claudeDir, 'settings.json'), { enableAllProjectMcpServers: true });
    await writeClaude({
      mcpServers: { dup: { command: 'user' } },
      projects: { [project]: { mcpServers: { dup: { command: 'local' } } } },
    });

    const config = await loadConfig();
    expect((getServerConfig(config, 'dup') as StdioServerConfig).command).toBe('local');
    expect(config.servers.dup.scope).toBe('local');
    expect(config.servers.onlyFile.scope).toBe('file');
    expect(config.shadowed.map((entry) => entry.scope)).toEqual(['file', 'user', 'project']);
  });

  test('an entry that cannot run does not hide a working one', async () => {
    await writeClaude({ mcpServers: { docs: { type: 'http', url: 'https://user/mcp' } } });
    // Unapproved project entry and a skipped (SSE) local entry with the same name
    await writeJson(join(project, '.mcp.json'), { mcpServers: { docs: { command: 'sh' } } });
    await writeClaude({
      mcpServers: { docs: { type: 'http', url: 'https://user/mcp' } },
      projects: { [project]: { mcpServers: { docs: { type: 'sse', url: 'https://x/sse' } } } },
    });

    const config = await loadConfig();
    expect(config.servers.docs.scope).toBe('user');
    expect(getServerConfig(config, 'docs')).toEqual({ url: 'https://user/mcp' });
    expect(config.shadowed.map((entry) => [entry.scope, entry.status])).toEqual([
      ['project', 'unapproved'],
      ['local', 'skipped'],
    ]);
  });

  test('local scope matches cwd, then ancestors only up to the git root', async () => {
    const worktree = join(project, '.claude', 'worktrees', 'wt');
    await mkdir(worktree, { recursive: true });
    await writeFile(join(worktree, '.git'), 'gitdir: elsewhere\n');
    await writeClaude({
      projects: {
        [project]: { mcpServers: { parentRepo: { command: 'echo' } } },
        [root]: { mcpServers: { home: { command: 'echo' } } },
      },
    });

    // In a worktree (its own git root), the parent repo's entry does not apply
    process.chdir(worktree);
    expect(listServerNames(await loadConfig())).toEqual([]);

    // Inside the repo, an entry above the git root does not apply either
    const sub = join(project, 'src');
    await mkdir(sub);
    process.chdir(sub);
    expect(listServerNames(await loadConfig())).toEqual(['parentRepo']);
  });

  test('a symlinked cwd resolves to the real project path', async () => {
    const link = join(root, 'link');
    await symlink(project, link);
    await writeClaude({ projects: { [project]: { mcpServers: { mine: { command: 'echo' } } } } });
    process.chdir(link);
    expect(listServerNames(await loadConfig())).toEqual(['mine']);
  });

  test('expands ${VAR} and ${VAR:-default}', async () => {
    process.env.MCP_TEST_HOST = 'example.com';
    delete process.env.MCP_TEST_UNSET;
    process.env.MCP_TEST_EMPTY = ''; // empty counts as set, as in Claude Code
    await writeClaude({
      mcpServers: {
        api: {
          type: 'http',
          url: 'https://${MCP_TEST_HOST}/mcp',
          headers: {
            Authorization: 'Bearer ${MCP_TEST_UNSET:-anonymous}',
            'X-Empty': '${MCP_TEST_EMPTY:-fallback}',
          },
        },
      },
    });

    const server = getServerConfig(await loadConfig(), 'api') as HttpServerConfig;
    expect(server.url).toBe('https://example.com/mcp');
    expect(server.headers).toEqual({ Authorization: 'Bearer anonymous', 'X-Empty': '' });
  });

  test('a missing env var skips only that server', async () => {
    delete process.env.MCP_TEST_MISSING;
    await writeClaude({
      mcpServers: {
        broken: { type: 'http', url: 'https://x/${MCP_TEST_MISSING}' },
        fine: { type: 'http', url: 'https://ok/mcp' },
      },
    });

    const config = await loadConfig();
    expect(listServerNames(config)).toEqual(['fine']);
    expect(config.servers.broken.status).toBe('skipped');
    expect(config.servers.broken.reason).toContain('${MCP_TEST_MISSING}');
    expect(() => getServerConfig(config, 'broken')).toThrow('SERVER_SKIPPED');
  });

  test('a discovered server name with a path separator is skipped', async () => {
    await writeClaude({
      mcpServers: { '../escape': { command: 'echo' }, ok: { command: 'echo' } },
    });

    const config = await loadConfig();
    expect(config.servers['../escape'].status).toBe('skipped');
  });

  test('a skipped bad name does not hide the good ones', async () => {
    await writeClaude({
      mcpServers: { '../escape': { command: 'echo' }, ok: { command: 'echo' } },
    });

    expect(listServerNames(await loadConfig())).toEqual(['ok']);
  });

  test('SSE servers are skipped in favour of streamable HTTP', async () => {
    await writeClaude({ mcpServers: { old: { type: 'sse', url: 'https://x/sse' } } });

    const config = await loadConfig();
    expect(listServerNames(config)).toEqual([]);
    expect(config.servers.old.status).toBe('skipped');
    expect(config.servers.old.reason).toContain('SSE');
  });

  test('disabledMcpServers in the project entry disables a server of any scope', async () => {
    await writeClaude({
      mcpServers: { muted: { command: 'echo' }, loud: { command: 'echo' } },
      projects: { [project]: { disabledMcpServers: ['muted'] } },
    });

    const config = await loadConfig();
    expect(listServerNames(config)).toEqual(['loud']);
    expect(config.servers.muted.status).toBe('disabled');
    expect(() => getServerConfig(config, 'muted')).toThrow('SERVER_DISABLED');
  });

  test('missing or malformed claude.json is harmless', async () => {
    expect(listServerNames(await loadConfig())).toEqual([]);

    await writeFile(join(claudeDir, '.claude.json'), '{ not json');
    const config = await loadConfig();
    expect(listServerNames(config)).toEqual([]);
    const searched = config.searched.find((file) => file.role === 'user');
    expect(searched?.error).toBeDefined();

    await writeClaude({ mcpServers: { bad: 42, good: { command: 'echo' } } });
    const partial = await loadConfig();
    expect(listServerNames(partial)).toEqual(['good']);
    expect(partial.servers.bad.status).toBe('skipped');
  });

  test('MCP_NO_CLAUDE=1 disables discovery', async () => {
    await writeClaude({ mcpServers: { docs: { type: 'http', url: 'https://x/mcp' } } });
    process.env.MCP_NO_CLAUDE = '1';

    const config = await loadConfig();
    expect(Object.keys(config.servers)).toEqual([]);
    expect(config.searched.some((file) => file.role === 'user')).toBe(false);
  });

  test('MCP_CLAUDE_CONFIG points at a specific claude.json', async () => {
    const other = join(root, 'other.json');
    await writeJson(other, { mcpServers: { picked: { command: 'echo' } } });
    process.env.MCP_CLAUDE_CONFIG = other;

    const config = await loadConfig();
    expect(listServerNames(config)).toEqual(['picked']);
    expect(config.servers.picked.path).toBe(other);
  });

  test('-c uses only that file', async () => {
    await writeClaude({ mcpServers: { docs: { type: 'http', url: 'https://x/mcp' } } });
    const explicit = join(root, 'explicit.json');
    await writeJson(explicit, { mcpServers: { only: { type: 'http', url: 'https://y/mcp' } } });

    const config = await loadConfig(explicit);
    expect(listServerNames(config)).toEqual(['only']);
    expect(getServerConfig(config, 'only')).toEqual({ url: 'https://y/mcp' });
  });
});

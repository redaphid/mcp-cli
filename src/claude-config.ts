/**
 * Claude Code config discovery: the MCP servers Claude Code sees from a directory.
 *
 * - user scope:    <claude.json> top-level `mcpServers`
 * - local scope:   <claude.json> `projects[<cwd or nearest ancestor>].mcpServers`
 * - project scope: `.mcp.json` in cwd and each parent up to the git root
 *
 * Project-scope servers need approval, as in Claude Code: `enableAllProjectMcpServers`
 * or `enabledMcpjsonServers` in a settings file or the project entry.
 */

import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';

export type ClaudeScope = 'local' | 'project' | 'user';

/** One file's worth of raw server entries, at one scope */
export interface ClaudeLayer {
  scope: ClaudeScope;
  path: string;
  servers: Record<string, unknown>;
}

export interface SearchedFile {
  /** What the file contributes: a server scope, or approval settings */
  role: ClaudeScope | 'settings' | 'file';
  path: string;
  found: boolean;
  error?: string;
  /** Why a found file was only partly used */
  note?: string;
}

export interface ClaudeDiscovery {
  /** Lowest precedence first: user, project (farthest first), local */
  layers: ClaudeLayer[];
  searched: SearchedFile[];
  /** Names disabled for this project (`disabledMcpServers`), any scope */
  disabled: Set<string>;
  /** Decide whether a project-scope (.mcp.json) server may start */
  projectApproval: (name: string) => 'approved' | 'disabled' | 'unapproved';
}

/** True when MCP_NO_CLAUDE disables Claude Code discovery */
export function isClaudeDiscoveryDisabled(): boolean {
  const value = process.env.MCP_NO_CLAUDE?.toLowerCase();
  return value !== undefined && value !== '' && value !== '0' && value !== 'false';
}

/** Claude Code's config directory: $CLAUDE_CONFIG_DIR, else ~/.claude */
export function claudeConfigDir(): string {
  return process.env.CLAUDE_CONFIG_DIR
    ? resolve(process.env.CLAUDE_CONFIG_DIR)
    : join(homedir(), '.claude');
}

/** The claude.json path: $MCP_CLAUDE_CONFIG, $CLAUDE_CONFIG_DIR/.claude.json, or ~/.claude.json */
export function claudeJsonPath(): string {
  if (process.env.MCP_CLAUDE_CONFIG) return resolve(process.env.MCP_CLAUDE_CONFIG);
  if (process.env.CLAUDE_CONFIG_DIR)
    return join(resolve(process.env.CLAUDE_CONFIG_DIR), '.claude.json');
  return join(homedir(), '.claude.json');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Read a JSON object; a missing or malformed file is recorded, never thrown */
function readJson(
  path: string,
  role: SearchedFile['role'],
  searched: SearchedFile[]
): Record<string, unknown> | undefined {
  if (!existsSync(path)) {
    searched.push({ role, path, found: false });
    return undefined;
  }
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf-8'));
    if (!isRecord(parsed)) throw new Error('top level is not an object');
    searched.push({ role, path, found: true });
    return parsed;
  } catch (error) {
    searched.push({ role, path, found: true, error: (error as Error).message });
    return undefined;
  }
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
}

/** Directories from `start` up to (and including) the git root; just `start` outside a repo */
function projectDirs(start: string): string[] {
  const dirs: string[] = [];
  let dir = start;
  for (;;) {
    dirs.push(dir);
    if (existsSync(join(dir, '.git'))) return dirs;
    const parent = dirname(dir);
    if (parent === dir) return [start];
    dir = parent;
  }
}

/** The `projects` entry for cwd, else its nearest ancestor up to the git root */
function findProjectEntry(
  projects: unknown,
  dirs: string[]
): { key: string; entry: Record<string, unknown> } | undefined {
  if (!isRecord(projects)) return undefined;
  for (const dir of dirs) {
    const entry = projects[dir];
    if (isRecord(entry)) return { key: dir, entry };
  }
  return undefined;
}

/**
 * The checkout a git root belongs to: for a linked worktree (`.git` is a file pointing
 * into `<main>/.git/worktrees/<name>`, which has a `commondir`), the main checkout's
 * root; otherwise the root itself (a submodule's `.git` file has no `commondir`)
 */
function mainCheckoutRoot(gitRoot: string): string {
  try {
    const dotGit = join(gitRoot, '.git');
    const match = /^gitdir:\s*(.+)$/m.exec(readFileSync(dotGit, 'utf8'));
    if (!match) return gitRoot;
    const gitDir = resolve(gitRoot, match[1].trim());
    const common = resolve(gitDir, readFileSync(join(gitDir, 'commondir'), 'utf8').trim());
    return basename(common) === '.git' ? realDir(dirname(common)) : gitRoot;
  } catch {
    return gitRoot; // a .git directory (EISDIR), or no commondir: not a linked worktree
  }
}

/**
 * The `~/.claude.json` projects key Claude Code stores workspace trust under: the git
 * repository root (the main checkout's root for a worktree), or cwd outside a repository
 */
function trustKey(dirs: string[]): string {
  const last = dirs[dirs.length - 1];
  return existsSync(join(last, '.git')) ? mainCheckoutRoot(last) : dirs[0];
}

/**
 * True when Claude Code's trust dialog was accepted for exactly this key. Trusting a
 * parent folder does not count: Claude Code still asks before connecting .mcp.json
 * servers there, and a repository's own approvals don't count (code.claude.com/docs/en/
 * permissions, "What runs before you trust a folder"). A clone under a trusted folder is
 * therefore untrusted.
 */
function isTrusted(projects: unknown, key: string): boolean {
  if (!isRecord(projects)) return false;
  const entry = projects[key];
  return isRecord(entry) && entry.hasTrustDialogAccepted === true;
}

function realDir(path: string): string {
  try {
    return realpathSync(resolve(path));
  } catch {
    return resolve(path);
  }
}

/**
 * Discover Claude Code's MCP server layers for `cwd`
 */
export function discoverClaudeConfig(cwd = process.cwd()): ClaudeDiscovery {
  const searched: SearchedFile[] = [];
  const layers: ClaudeLayer[] = [];
  const root = realDir(cwd);

  const claudePath = claudeJsonPath();
  const claude = readJson(claudePath, 'user', searched);

  if (claude && isRecord(claude.mcpServers)) {
    layers.push({ scope: 'user', path: claudePath, servers: claude.mcpServers });
  }

  // Project scope: farthest .mcp.json first so nearer files override
  const dirs = projectDirs(root);
  const mcpJsonDirs: string[] = [];
  for (const dir of dirs.toReversed()) {
    const path = join(dir, '.mcp.json');
    const file = readJson(path, 'project', searched);
    if (file && isRecord(file.mcpServers)) {
      layers.push({ scope: 'project', path, servers: file.mcpServers });
      mcpJsonDirs.push(dir);
    }
  }

  const project = findProjectEntry(claude?.projects, dirs);
  const local = project?.entry;
  searched.push({
    role: 'local',
    path: `${claudePath}#projects[${project?.key ?? root}]`,
    found: project !== undefined,
  });
  if (project && isRecord(local?.mcpServers)) {
    layers.push({
      scope: 'local',
      path: `${claudePath}#projects[${project.key}]`,
      servers: local.mcpServers,
    });
  }

  // Approval settings. User settings and the claude.json project entry always count.
  // A project's own .claude/settings{,.local}.json is committed with the repo, so (as in
  // Claude Code) its approvals count only once the folder is trusted; otherwise a cloned
  // repo could approve its own .mcp.json commands. Its disables always count.
  const userSettings = [
    join(claudeConfigDir(), 'settings.json'),
    join(claudeConfigDir(), 'settings.local.json'),
  ].map((path) => readJson(path, 'settings', searched));
  const approving = userSettings.filter((s): s is Record<string, unknown> => s !== undefined);
  const disabling = [...approving];
  if (local) {
    approving.push(local);
    disabling.push(local);
  }

  const key = trustKey(dirs);
  const trusted = isTrusted(claude?.projects, key);
  for (const dir of new Set([...mcpJson{,.local}.json is committed with the repo, so (as in
  // Claude Code) its approvals count only once the folder is trusted; otherwise a cloned
  // repo could approve its own .mcp.json commands. Its disables always count.
  const userSettings = [
    join(claudeConfigDir(), 'settings.json'),
    join(claudeConfigDir(), 'settings.local.json'),
  ].map((path) => readJson(path, 'settings', searched));
  const approving = userSettings.filter((s): s is Record<string, unknown> => s !== undefined);
  const disabling = [...approving];
  if (local) {
    approving.push(local);
    disabling.push(local);
  }

  const key = trustKey(dirs);
  const trusted = isTrusted(claude?.projects, key);
  for (const dir of new Set([...mcpJsonDirs, root])) {
    for (const name of ['settings.json', 'settings.local.json']) {
      const settings = readJson(join(dir, '.claude', name), 'settings', searched);
      if (!settings) continue;
      disabling.push(settings);
      if (trusted) approving.push(settings);
      else
        searched[searched.length - 1].note = `${key} not trusted in Claude Code; approvals ignored`;
    }
  }

  const enabled = new Set(approving.flatMap((s) => stringList(s.enabledMcpjsonServers)));
  const disabledJson = new Set(disabling.flatMap((s) => stringList(s.disabledMcpjsonServers)));
  const enableAll = approving.some((s) => s.enableAllProjectMcpServers === true);

  return {
    layers,
    searched,
    disabled: new Set(stringList(local?.disabledMcpServers)),
    projectApproval: (name) => {
      if (disabledJson.has(name)) return 'disabled';
      if (enableAll || enabled.has(name)) return 'approved';
      return 'unapproved';
    },
  };
}

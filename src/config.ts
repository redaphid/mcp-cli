/**
 * MCP-CLI Configuration Types and Loader
 */

import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

import {
  type SearchedFile,
  discoverClaudeConfig,
  isClaudeDiscoveryDisabled,
} from './claude-config.js';
import {
  ErrorCode,
  configInvalidJsonError,
  configMissingFieldError,
  configNotFoundError,
  formatCliError,
  serverDisabledError,
  serverNotFoundError,
  serverUnavailableError,
} from './errors.js';

export type { SearchedFile } from './claude-config.js';

/**
 * Base server configuration with tool filtering
 *
 * Tool Filtering Rules:
 * - If allowedTools is specified, only tools matching those patterns are available
 * - If disabledTools is specified, tools matching those patterns are excluded
 * - disabledTools takes precedence over allowedTools (a tool in both lists is disabled)
 * - Patterns support glob syntax (e.g., "read_*", "*file*")
 */
export interface BaseServerConfig {
  /** Set to false to hide the server from all commands (default: true) */
  enabled?: boolean;
  /** Glob patterns for tools to allow (if empty/undefined, all tools are allowed) */
  allowedTools?: string[];
  /** Glob patterns for tools to exclude (takes precedence over allowedTools) */
  disabledTools?: string[];
}

/**
 * stdio server configuration (local process)
 */
export interface StdioServerConfig extends BaseServerConfig {
  command: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
}

/**
 * HTTP server configuration (remote)
 */
export interface HttpServerConfig extends BaseServerConfig {
  url: string;
  headers?: Record<string, string>;
  timeout?: number;
}

export type ServerConfig = StdioServerConfig | HttpServerConfig;

/**
 * Where a server came from. Claude Code scopes: `local` (claude.json project entry),
 * `project` (.mcp.json), `user` (claude.json top level); `file` is an mcp_servers.json.
 */
export type ServerScope = 'local' | 'project' | 'user' | 'file';

/**
 * - enabled: runnable
 * - disabled: turned off (`enabled: false`, or disabled in Claude Code)
 * - unapproved: a .mcp.json server Claude Code has not been allowed to start
 * - skipped: unusable entry (bad shape, SSE, missing env var)
 */
export type ServerStatus = 'enabled' | 'disabled' | 'unapproved' | 'skipped';

export interface ServerEntry {
  name: string;
  scope: ServerScope;
  /** Source file; a claude.json project entry is `<file>#projects[<dir>]` */
  path: string;
  status: ServerStatus;
  reason?: string;
  /** Present for enabled and disabled servers */
  config?: ServerConfig;
}

export interface McpServersConfig {
  /** Configs of enabled and disabled servers, by name */
  mcpServers: Record<string, ServerConfig>;
  /** The winning entry for every name, whatever its status */
  servers: Record<string, ServerEntry>;
  /** Entries overridden by a higher-precedence scope */
  shadowed: ServerEntry[];
  /** Files consulted, in order */
  searched: SearchedFile[];
}

// ============================================================================
// Tool Filtering
// ============================================================================

/**
 * Simple glob pattern matcher for tool names
 * Supports * (any characters) and ? (single character)
 */
function matchesPattern(name: string, pattern: string): boolean {
  // Convert glob pattern to regex
  const regexPattern = pattern
    .replace(/[.+^${}()|[\]\\]/g, '\\$&') // Escape special regex chars
    .replace(/\*/g, '.*') // * matches any characters
    .replace(/\?/g, '.'); // ? matches single character

  return new RegExp(`^${regexPattern}$`, 'i').test(name);
}

/**
 * Check if a tool name matches any of the given patterns
 */
function matchesAnyPattern(name: string, patterns: string[]): boolean {
  return patterns.some((pattern) => matchesPattern(name, pattern));
}

/**
 * Filter tools based on allowedTools and disabledTools configuration
 *
 * Rules:
 * - If allowedTools is specified, only tools matching those patterns are available
 * - If disabledTools is specified, tools matching those patterns are excluded
 * - disabledTools takes precedence over allowedTools
 *
 * @param tools - Array of tools with name property
 * @param config - Server config with optional allowedTools/disabledTools
 * @returns Filtered array of tools
 */
export function filterTools<T extends { name: string }>(tools: T[], config: ServerConfig): T[] {
  const { allowedTools, disabledTools } = config;

  return tools.filter((tool) => {
    // First check if tool is in disabledTools (takes precedence)
    if (disabledTools && disabledTools.length > 0) {
      if (matchesAnyPattern(tool.name, disabledTools)) {
        return false;
      }
    }

    // Then check if allowedTools is specified
    if (allowedTools && allowedTools.length > 0) {
      return matchesAnyPattern(tool.name, allowedTools);
    }

    // No filtering specified, allow all
    return true;
  });
}

/**
 * Check if a specific tool is allowed by the config
 *
 * @param toolName - Name of the tool to check
 * @param config - Server config with optional allowedTools/disabledTools
 * @returns true if tool is allowed, false otherwise
 */
export function isToolAllowed(toolName: string, config: ServerConfig): boolean {
  const { allowedTools, disabledTools } = config;

  // First check if tool is in disabledTools (takes precedence)
  if (disabledTools && disabledTools.length > 0) {
    if (matchesAnyPattern(toolName, disabledTools)) {
      return false;
    }
  }

  // Then check if allowedTools is specified
  if (allowedTools && allowedTools.length > 0) {
    return matchesAnyPattern(toolName, allowedTools);
  }

  // No filtering specified, allow all
  return true;
}

/**
 * Check if a server config is HTTP-based
 */
export function isHttpServer(config: ServerConfig): config is HttpServerConfig {
  return 'url' in config;
}

/**
 * Check if a server config is stdio-based
 */
export function isStdioServer(config: ServerConfig): config is StdioServerConfig {
  return 'command' in config;
}

// ============================================================================
// Environment Variables & Runtime Configuration
// ============================================================================

/**
 * Default configuration values - centralized to avoid inline magic numbers
 */
export const DEFAULT_TIMEOUT_SECONDS = 1800; // 30 minutes
export const DEFAULT_TIMEOUT_MS = DEFAULT_TIMEOUT_SECONDS * 1000;
export const DEFAULT_CONCURRENCY = 5;
export const DEFAULT_MAX_RETRIES = 3;
export const DEFAULT_RETRY_DELAY_MS = 1000; // 1 second base delay
export const DEFAULT_DAEMON_TIMEOUT_SECONDS = 60; // 60 seconds idle timeout

/**
 * Debug logging utility - only logs when MCP_DEBUG is set
 */
export function debug(message: string): void {
  if (process.env.MCP_DEBUG) {
    console.error(`[mcp-cli] ${message}`);
  }
}

/**
 * Get configured timeout in milliseconds
 * @env MCP_TIMEOUT - timeout in seconds (default: 1800 = 30 minutes)
 */
export function getTimeoutMs(): number {
  const envTimeout = process.env.MCP_TIMEOUT;
  if (envTimeout) {
    const seconds = Number.parseInt(envTimeout, 10);
    if (!Number.isNaN(seconds) && seconds > 0) {
      return seconds * 1000;
    }
  }
  return DEFAULT_TIMEOUT_MS;
}

export const DEFAULT_CONNECT_TIMEOUT_MS = 30_000;

/**
 * How long connecting may take before it fails.
 * @env MCP_CONNECT_TIMEOUT - seconds. Unset: 30s for HTTP servers, whose filtered ports
 * otherwise hang; MCP_TIMEOUT for stdio servers, since `npx` may install the server first.
 * Never longer than MCP_TIMEOUT.
 */
export function getConnectTimeoutMs(transport: 'http' | 'stdio'): number {
  const seconds = Number.parseInt(process.env.MCP_CONNECT_TIMEOUT ?? '', 10);
  const total = getTimeoutMs();
  if (seconds > 0) return Math.min(seconds * 1000, total);
  return transport === 'http' ? Math.min(DEFAULT_CONNECT_TIMEOUT_MS, total) : total;
}

/**
 * Get concurrency limit for parallel server connections
 * @env MCP_CONCURRENCY - max parallel connections (default: 5)
 */
export function getConcurrencyLimit(): number {
  const envConcurrency = process.env.MCP_CONCURRENCY;
  if (envConcurrency) {
    const limit = Number.parseInt(envConcurrency, 10);
    if (!Number.isNaN(limit) && limit > 0) {
      return limit;
    }
  }
  return DEFAULT_CONCURRENCY;
}

/**
 * Get max retry attempts for transient failures
 * @env MCP_MAX_RETRIES - max retry attempts (default: 3, use 0 to disable retries)
 */
export function getMaxRetries(): number {
  const envRetries = process.env.MCP_MAX_RETRIES;
  if (envRetries) {
    const retries = Number.parseInt(envRetries, 10);
    if (!Number.isNaN(retries) && retries >= 0) {
      return retries;
    }
  }
  return DEFAULT_MAX_RETRIES;
}

/**
 * Get base delay for retry backoff in milliseconds
 * @env MCP_RETRY_DELAY - base delay in milliseconds (default: 1000)
 */
export function getRetryDelayMs(): number {
  const envDelay = process.env.MCP_RETRY_DELAY;
  if (envDelay) {
    const delay = Number.parseInt(envDelay, 10);
    if (!Number.isNaN(delay) && delay > 0) {
      return delay;
    }
  }
  return DEFAULT_RETRY_DELAY_MS;
}

// ============================================================================
// Daemon Configuration
// ============================================================================

/**
 * Check if daemon mode is enabled
 * @env MCP_NO_DAEMON - set to "1" to disable daemon, force fresh connections
 */
export function isDaemonEnabled(): boolean {
  return process.env.MCP_NO_DAEMON !== '1';
}

/**
 * Get daemon idle timeout in milliseconds
 * @env MCP_DAEMON_TIMEOUT - timeout in seconds (default: 60)
 */
export function getDaemonTimeoutMs(): number {
  const envTimeout = process.env.MCP_DAEMON_TIMEOUT;
  if (envTimeout) {
    const seconds = Number.parseInt(envTimeout, 10);
    if (!Number.isNaN(seconds) && seconds > 0) {
      return seconds * 1000;
    }
  }
  return DEFAULT_DAEMON_TIMEOUT_SECONDS * 1000;
}

/**
 * Get the socket directory for daemon connections
 * Uses platform-appropriate temp directory
 */
export function getSocketDir(): string {
  const uid = process.getuid?.() ?? 'unknown';
  // macOS uses /var/folders which is auto-cleaned, Linux uses /tmp
  const base = process.platform === 'darwin' ? '/tmp' : '/tmp';
  return join(base, `mcp-cli-${uid}`);
}

/**
 * Create the socket directory if needed, refusing one another user could tamper with
 * (not a real directory, not owned by us, or group/world accessible).
 */
export function ensureSocketDir(dir = getSocketDir()): string {
  try {
    mkdirSync(dir, { mode: 0o700 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }

  const stat = lstatSync(dir);
  const uid = process.getuid?.();
  const unsafe =
    !stat.isDirectory() || (uid !== undefined && (stat.uid !== uid || (stat.mode & 0o077) !== 0));

  if (unsafe) {
    throw new Error(
      `Refusing to use daemon socket directory ${dir}: it must be a directory owned by the current user with mode 0700`
    );
  }

  return dir;
}

/**
 * Get socket path for a specific server
 */
export function getSocketPath(serverName: string): string {
  return join(getSocketDir(), `${serverName}.sock`);
}

/**
 * Get PID file path for a specific server daemon
 */
export function getPidPath(serverName: string): string {
  return join(getSocketDir(), `${serverName}.pid`);
}

/** A stable, opaque namespace for credentials and their daemon. */
export function getCredentialIdentity(
  configPath: string,
  serverName: string,
  endpoint: string
): string {
  const url = new URL(endpoint);
  url.hash = '';
  return createHash('sha256')
    .update(`${resolve(configPath)}\0${serverName}\0${url.toString()}`)
    .digest('hex')
    .slice(0, 32);
}

/**
 * Generate a hash of server config for stale detection
 * Returns consistent hash for identical configs
 */
export function getConfigHash(config: ServerConfig): string {
  const str = JSON.stringify(sortConfigValue(config));
  // Simple hash using Bun's native hashing
  const hasher = new Bun.CryptoHasher('sha256');
  hasher.update(str);
  return hasher.digest('hex').slice(0, 16); // First 16 chars is enough
}

function sortConfigValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortConfigValue);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .toSorted(([a], [b]) => a.localeCompare(b))
        .map(([key, child]) => [key, sortConfigValue(child)])
    );
  }
  return value;
}

// ============================================================================
// Loading
// ============================================================================

/**
 * Check if strict environment variable mode is enabled
 * @env MCP_STRICT_ENV - set to "false" to warn instead of error (default: true)
 */
function isStrictEnvMode(): boolean {
  const value = process.env.MCP_STRICT_ENV?.toLowerCase();
  return value !== 'false' && value !== '0';
}

/** `${VAR}` or `${VAR:-default}` */
const ENV_REF = /\$\{([^}:]+)(?::-([^}]*))?\}/g;

/**
 * Expand `${VAR}` and `${VAR:-default}` in every string of a value.
 * `:-default` applies only when VAR is unset (empty counts as set, as in Claude Code); unset vars without a default
 * expand to '' and are reported in `missing`.
 */
export function expandEnvVars<T>(value: T): { value: T; missing: string[] } {
  const missing: string[] = [];
  const walk = (node: unknown): unknown => {
    if (typeof node === 'string') {
      return node.replace(ENV_REF, (_match, name: string, fallback: string | undefined) => {
        const env = process.env[name];
        if (fallback !== undefined) return env !== undefined ? env : fallback;
        if (env === undefined) {
          missing.push(name);
          return '';
        }
        return env;
      });
    }
    if (Array.isArray(node)) return node.map(walk);
    if (node && typeof node === 'object') {
      return Object.fromEntries(Object.entries(node).map(([k, v]) => [k, walk(v)]));
    }
    return node;
  };
  return { value: walk(value) as T, missing: [...new Set(missing)] };
}

/** Strict substitution for an explicit -c config: missing vars fail the run */
function substituteEnvVarsStrict<T>(obj: T): T {
  const { value, missing } = expandEnvVars(obj);
  if (missing.length > 0) {
    const varList = missing.map((v) => `\${${v}}`).join(', ');
    const message = `Missing environment variable${missing.length > 1 ? 's' : ''}: ${varList}`;

    if (isStrictEnvMode()) {
      throw new Error(
        formatCliError({
          code: ErrorCode.CLIENT_ERROR,
          type: 'MISSING_ENV_VAR',
          message: message,
          details: 'Referenced in config but not set in environment',
          suggestion: `Set the variable(s) before running: export ${missing[0]}="value", use \${${missing[0]}:-default}, or set MCP_STRICT_ENV=false to use empty values`,
        })
      );
    }
    console.error(`[mcp-cli] Warning: ${message}`);
  }
  return value;
}

/** The user's home: $HOME when set (Bun's homedir() ignores later changes), else homedir() */
function homeDir(): string {
  return process.env.HOME || homedir();
}

/** The user's own mcp_servers.json files, in their home: never gated */
function homeConfigPaths(): string[] {
  const home = homeDir();
  return [join(home, '.mcp_servers.json'), join(home, '.config', 'mcp', 'mcp_servers.json')];
}

/**
 * mcp_servers.json search paths (the first one found is used)
 */
export function getDefaultConfigPaths(): string[] {
  return [resolve('./mcp_servers.json'), ...homeConfigPaths()];
}

/**
 * True for a discovered mcp_servers.json that came with the current folder rather than
 * from the user's home. Like .mcp.json it may have arrived in a clone or an archive, so its
 * servers need the same Claude Code approval before they run.
 */
function isFolderConfig(path: string): boolean {
  const real = realPath(path);
  return !homeConfigPaths().some((home) => realPath(home) === real);
}

function realPath(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((v) => typeof v === 'string');
}

function isStringRecord(value: unknown): value is Record<string, string> {
  return isRecord(value) && Object.values(value).every((v) => typeof v === 'string');
}

/**
 * Turn one raw config entry (mcp_servers.json or Claude Code shape) into a ServerConfig,
 * or the reason it cannot run. Claude's `type` picks the transport; SSE is refused in
 * favour of streamable HTTP.
 */
export function normalizeServerEntry(raw: unknown): { config: ServerConfig } | { reason: string } {
  if (!isRecord(raw)) return { reason: 'entry is not an object' };

  const type = raw.type;
  if (type === 'sse') {
    return { reason: 'SSE transport is not supported; use a streamable HTTP ("http") URL' };
  }
  if (type !== undefined && type !== 'stdio' && type !== 'http') {
    return { reason: `unsupported transport type ${JSON.stringify(type)}` };
  }

  const hasCommand = typeof raw.command === 'string' && raw.command !== '';
  const hasUrl = typeof raw.url === 'string' && raw.url !== '';
  const wantsHttp = type === 'http' || (type === undefined && hasUrl);

  if (hasCommand && hasUrl && type === undefined) {
    return { reason: 'has both "command" and "url"' };
  }

  const common: BaseServerConfig = {};
  if ('enabled' in raw) {
    if (typeof raw.enabled !== 'boolean') return { reason: '"enabled" must be true or false' };
    common.enabled = raw.enabled;
  }
  if (isStringArray(raw.allowedTools)) common.allowedTools = raw.allowedTools;
  if (isStringArray(raw.disabledTools)) common.disabledTools = raw.disabledTools;

  if (wantsHttp) {
    if (!hasUrl) return { reason: 'missing "url"' };
    const config: HttpServerConfig = { ...common, url: raw.url as string };
    if (raw.headers !== undefined) {
      if (!isStringRecord(raw.headers)) return { reason: '"headers" must map names to strings' };
      config.headers = raw.headers;
    }
    if (typeof raw.timeout === 'number') config.timeout = raw.timeout;
    return { config };
  }

  if (!hasCommand) return { reason: 'missing "command" (stdio) or "url" (http)' };
  const config: StdioServerConfig = { ...common, command: raw.command as string };
  if (raw.args !== undefined) {
    if (!isStringArray(raw.args)) return { reason: '"args" must be an array of strings' };
    config.args = raw.args;
  }
  if (raw.env !== undefined) {
    if (!isStringRecord(raw.env)) return { reason: '"env" must map names to strings' };
    config.env = raw.env;
  }
  if (typeof raw.cwd === 'string') config.cwd = raw.cwd;
  return { config };
}

/**
 * Why a server name cannot be used, or undefined. Names become daemon socket and PID file
 * names (`getSocketPath`), so a path separator would leave the socket dir.
 */
function serverNameProblem(name: string): string | undefined {
  if (name === '') return 'the name is empty';
  // oxlint-disable-next-line no-control-regex -- control characters are what is refused
  if (/[/\\\u0000-\u001f]/.test(name)) {
    return 'a server name may not contain "/", "\\" or control characters';
  }
  return undefined;
}

/** Normalize and expand one discovered entry; problems mark only this server */
function discoveredEntry(
  name: string,
  raw: unknown,
  scope: ServerScope,
  path: string
): ServerEntry {
  const badName = serverNameProblem(name);
  if (badName) return { name, scope, path, status: 'skipped', reason: badName };
  const normalized = normalizeServerEntry(raw);
  if ('reason' in normalized) {
    return { name, scope, path, status: 'skipped', reason: normalized.reason };
  }
  const { value, missing } = expandEnvVars(normalized.config);
  if (missing.length > 0) {
    const vars = missing.map((v) => `\${${v}}`).join(', ');
    return { name, scope, path, status: 'skipped', reason: `missing environment variable ${vars}` };
  }
  const status = value.enabled === false ? 'disabled' : 'enabled';
  return { name, scope, path, status, config: value };
}

function buildConfig(entries: ServerEntry[], searched: SearchedFile[]): McpServersConfig {
  const servers: Record<string, ServerEntry> = {};
  const shadowed: ServerEntry[] = [];
  // Entries arrive lowest precedence first. A higher scope wins, except that an entry
  // that cannot run (unapproved, skipped) never hides one that can (enabled, disabled).
  const usable = (entry: ServerEntry) => entry.status === 'enabled' || entry.status === 'disabled';
  for (const entry of entries) {
    const previous = servers[entry.name];
    if (previous && usable(previous) && !usable(entry)) {
      shadowed.push(entry);
      continue;
    }
    if (previous) shadowed.push(previous);
    servers[entry.name] = entry;
  }

  const mcpServers: Record<string, ServerConfig> = {};
  for (const [name, entry] of Object.entries(servers)) {
    if (entry.config) mcpServers[name] = entry.config;
  }
  return { mcpServers, servers, shadowed, searched };
}

function invalidServerError(
  serverName: string,
  message: string,
  details: string,
  suggestion: string
) {
  return new Error(
    formatCliError({
      code: ErrorCode.CLIENT_ERROR,
      type: 'CONFIG_INVALID_SERVER',
      message: message.replace('%s', serverName),
      details,
      suggestion,
    })
  );
}

/** Load the one file named by -c/--config or MCP_CONFIG_PATH, strictly */
async function loadExplicitConfig(configPath: string): Promise<McpServersConfig> {
  if (!existsSync(configPath)) {
    throw new Error(formatCliError(configNotFoundError(configPath)));
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(await Bun.file(configPath).text());
  } catch (e) {
    // oxlint-disable-next-line eslint/preserve-caught-error -- parse message is already in the error details; the cause adds nothing
    throw new Error(formatCliError(configInvalidJsonError(configPath, (e as Error).message)));
  }

  if (!isRecord(parsed) || !isRecord(parsed.mcpServers)) {
    throw new Error(formatCliError(configMissingFieldError(configPath)));
  }

  if (Object.keys(parsed.mcpServers).length === 0) {
    console.error(
      '[mcp-cli] Warning: No servers configured in mcpServers. Add server configurations to use MCP tools.'
    );
  }

  for (const [serverName, serverConfig] of Object.entries(parsed.mcpServers)) {
    const badName = serverNameProblem(serverName);
    if (badName) {
      throw invalidServerError(
        serverName,
        'Invalid server name "%s"',
        badName,
        'Rename the server to letters, digits, "-", "_" or "."'
      );
    }
    if (!isRecord(serverConfig)) {
      throw invalidServerError(
        serverName,
        'Invalid server configuration for "%s"',
        'Server config must be an object',
        `Use { "command": "..." } for stdio or { "url": "..." } for HTTP`
      );
    }

    const hasCommand = 'command' in serverConfig;
    const hasUrl = 'url' in serverConfig;

    if (!hasCommand && !hasUrl) {
      throw invalidServerError(
        serverName,
        'Server "%s" missing required field',
        `Must have either "command" (for stdio) or "url" (for HTTP)`,
        `Add "command": "npx ..." for local servers or "url": "https://..." for remote servers`
      );
    }

    if (hasCommand && hasUrl) {
      throw invalidServerError(
        serverName,
        'Server "%s" has both "command" and "url"',
        'A server must be either stdio (command) or HTTP (url), not both',
        `Remove one of "command" or "url"`
      );
    }

    if ('enabled' in serverConfig && typeof serverConfig.enabled !== 'boolean') {
      throw invalidServerError(
        serverName,
        'Server "%s" has an invalid "enabled" value',
        `"enabled" must be true or false, got ${JSON.stringify(serverConfig.enabled)}`,
        `Use "enabled": false to disable the server, or remove the field`
      );
    }
  }

  const expanded = substituteEnvVarsStrict(parsed.mcpServers);
  const entries: ServerEntry[] = Object.entries(expanded).map(([name, raw]) => {
    const normalized = normalizeServerEntry(raw);
    if ('reason' in normalized) {
      return {
        name,
        scope: 'file',
        path: configPath,
        status: 'skipped',
        reason: normalized.reason,
      };
    }
    const status = normalized.config.enabled === false ? 'disabled' : 'enabled';
    return { name, scope: 'file', path: configPath, status, config: normalized.config };
  });

  return buildConfig(entries, [{ role: 'file', path: configPath, found: true }]);
}

/** Read the first mcp_servers.json on the search path; a bad file warns and is skipped */
function discoverFileServers(searched: SearchedFile[]): ServerEntry[] {
  for (const path of getDefaultConfigPaths()) {
    if (!existsSync(path)) {
      searched.push({ role: 'file', path, found: false });
      continue;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(path, 'utf-8'));
    } catch (error) {
      const message = `invalid JSON: ${(error as Error).message}`;
      searched.push({ role: 'file', path, found: true, error: message });
      console.error(`[mcp-cli] Warning: ignoring ${path}: ${message}`);
      continue;
    }
    if (!isRecord(parsed) || !isRecord(parsed.mcpServers)) {
      searched.push({ role: 'file', path, found: true, error: 'missing "mcpServers" object' });
      console.error(`[mcp-cli] Warning: ignoring ${path}: missing "mcpServers" object`);
      continue;
    }
    searched.push({ role: 'file', path, found: true });
    return Object.entries(parsed.mcpServers).map(([name, raw]) =>
      discoveredEntry(name, raw, 'file', path)
    );
  }
  return [];
}

/**
 * Apply Claude Code's .mcp.json approval to a server that came with the current folder
 * (a .mcp.json server, or one from ./mcp_servers.json); unapproved fails closed
 */
function gateProjectEntry(
  entry: ServerEntry,
  projectApproval: (name: string) => 'approved' | 'disabled' | 'unapproved'
): void {
  if (entry.status !== 'enabled') return;
  const approval = projectApproval(entry.name);
  if (approval === 'disabled') {
    entry.status = 'disabled';
    entry.reason = 'listed in disabledMcpjsonServers';
  } else if (approval === 'unapproved') {
    entry.status = 'unapproved';
    entry.reason =
      'project server not approved; approve it in Claude Code or add it to enabledMcpjsonServers';
  }
}

/**
 * Discover servers the way Claude Code does, plus mcp_servers.json.
 * Precedence on a name clash: local > project > user > mcp_servers.json.
 */
function discoverConfig(): McpServersConfig {
  const searched: SearchedFile[] = [];
  const entries = discoverFileServers(searched);
  const folderEntries = entries.filter((entry) => isFolderConfig(entry.path));

  if (isClaudeDiscoveryDisabled()) {
    debug('Claude Code discovery disabled by MCP_NO_CLAUDE');
    for (const entry of folderEntries) {
      if (entry.status !== 'enabled') continue;
      entry.status = 'unapproved';
      entry.reason =
        'mcp_servers.json in this folder needs Claude Code approval, off with MCP_NO_CLAUDE; name it with -c to run it';
    }
    return buildConfig(entries, searched);
  }

  const claude = discoverClaudeConfig();
  searched.push(...claude.searched);
  for (const entry of folderEntries) gateProjectEntry(entry, claude.projectApproval);
  for (const layer of claude.layers) {
    for (const [name, raw] of Object.entries(layer.servers)) {
      const entry = discoveredEntry(name, raw, layer.scope, layer.path);
      if (layer.scope === 'project') gateProjectEntry(entry, claude.projectApproval);
      if (entry.status === 'enabled' && claude.disabled.has(name)) {
        entry.status = 'disabled';
        entry.reason = 'disabled for this project in Claude Code (disabledMcpServers)';
      }
      if (entry.status === 'skipped') {
        debug(`${name} (${layer.scope}, ${layer.path}): skipped - ${entry.reason}`);
      }
      entries.push(entry);
    }
  }

  return buildConfig(entries, searched);
}

/**
 * Load MCP servers configuration.
 *
 * With -c/--config or MCP_CONFIG_PATH, only that file is used (strict).
 * Otherwise servers come from Claude Code's config and the mcp_servers.json search path.
 */
export async function loadConfig(explicitPath?: string): Promise<McpServersConfig> {
  const configPath = explicitPath ?? process.env.MCP_CONFIG_PATH;
  if (configPath) return loadExplicitConfig(resolve(configPath));
  return discoverConfig();
}

/**
 * Get a specific runnable server config by name
 */
export function getServerConfig(config: McpServersConfig, serverName: string): ServerConfig {
  const entry = config.servers[serverName];
  if (!entry) {
    throw new Error(formatCliError(serverNotFoundError(serverName, listServerNames(config))));
  }
  if (entry.status === 'disabled') {
    throw new Error(formatCliError(serverDisabledError(serverName, entry)));
  }
  if (entry.status !== 'enabled' || !entry.config) {
    throw new Error(formatCliError(serverUnavailableError(serverName, entry)));
  }
  return entry.config;
}

/**
 * The file a server came from; it namespaces OAuth credentials and the daemon
 */
export function getServerSourcePath(
  config: McpServersConfig,
  serverName: string
): string | undefined {
  return config.servers[serverName]?.path.replace(/#projects\[.*\]$/, '');
}

/**
 * List enabled (runnable) server names
 */
export function listServerNames(config: McpServersConfig): string[] {
  return Object.values(config.servers)
    .filter((entry) => entry.status === 'enabled')
    .map((entry) => entry.name);
}

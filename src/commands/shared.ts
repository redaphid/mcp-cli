/**
 * Helpers shared by commands: options, config loading, probing servers
 */

import {
  type McpConnection,
  type ToolInfo,
  countSkills,
  debug,
  getConcurrencyLimit,
  getConnection,
  safeClose,
} from '../client.js';
import { processWithConcurrency } from '../concurrency.js';
import {
  type McpServersConfig,
  type ServerConfig,
  getServerConfig,
  getServerSourcePath,
  isHttpServer,
  loadConfig,
} from '../config.js';
import { type CliError, ErrorCode, formatCliError } from '../errors.js';
import type { ServerSummary } from '../primitives.js';

/** Options every command receives from the parser */
export interface CommandOptions {
  configPath?: string;
  format?: string;
  quiet: boolean;
  all: boolean;
  noTrunc: boolean;
  showSecrets: boolean;
  /** --arg key=value pairs, in order */
  argPairs: string[];
  /** -o/--output file */
  output?: string;
  /** --count: stop a stream after this many events */
  count?: number;
  /** --timeout: stop a stream after this many milliseconds */
  timeoutMs?: number;
}

export function exitWith(error: CliError): never {
  console.error(formatCliError(error));
  process.exit(error.code);
}

export async function loadConfigOrExit(configPath?: string): Promise<McpServersConfig> {
  try {
    return await loadConfig(configPath);
  } catch (error) {
    console.error((error as Error).message);
    process.exit(ErrorCode.CLIENT_ERROR);
  }
}

export function getServerConfigOrExit(config: McpServersConfig, serverName: string): ServerConfig {
  try {
    return getServerConfig(config, serverName);
  } catch (error) {
    console.error((error as Error).message);
    process.exit(ErrorCode.CLIENT_ERROR);
  }
}

/** Connect to a configured server, sourcing credentials from the file it came from */
export function connect(config: McpServersConfig, serverName: string): Promise<McpConnection> {
  return getConnection(
    serverName,
    getServerConfig(config, serverName),
    getServerSourcePath(config, serverName)
  );
}

export function transportOf(server: ServerConfig | undefined): string {
  if (!server) return '-';
  return isHttpServer(server) ? 'http' : 'stdio';
}

/**
 * An error message with the HTTP status when the SDK left it out
 * (`Error POSTing to endpoint:` with an empty body)
 */
export function describeError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  const found = [error, (error as { cause?: unknown })?.cause].find(
    (e) => typeof (e as { data?: { status?: unknown } })?.data?.status === 'number'
  ) as { data: { status: number; statusText?: string } } | undefined;
  if (!found) return message;
  const { status, statusText } = found.data;
  if (message.includes(String(status))) return message;
  const trimmed = message.replace(/[\s:]+$/, '');
  return `${trimmed} (HTTP ${status}${statusText ? ` ${statusText}` : ''})`;
}

export interface ServerProbe {
  name: string;
  tools: ToolInfo[];
  instructions?: string;
  /** Set only for servers that advertise the skills extension */
  skillCount?: number;
  /** Negotiated protocol version, serverInfo and capabilities (details only) */
  summary?: ServerSummary;
  error?: string;
  errorCode?: ErrorCode;
}

/** Connect to one server and list its tools; failures are returned, not thrown */
export async function probeServer(
  config: McpServersConfig,
  name: string,
  options: { details?: boolean } = {}
): Promise<ServerProbe> {
  let connection: McpConnection | null = null;
  try {
    connection = await connect(config, name);
    const tools = await connection.listTools();
    if (!options.details) return { name, tools };
    const instructions = await connection.getInstructions();
    const skillCount = await countSkills(name, connection);
    const summary = await connection.op('summary', {}).catch((error: unknown) => {
      debug(`${name}: summary failed - ${(error as Error).message}`);
      return undefined;
    });
    return { name, tools, instructions, skillCount, summary };
  } catch (error) {
    const message = describeError(error);
    debug(`${name}: connection failed - ${message}`);
    return { name, tools: [], error: message, errorCode: (error as { code?: ErrorCode }).code };
  } finally {
    if (connection) await safeClose(connection.close);
  }
}

/** Probe several servers concurrently (MCP_CONCURRENCY), sorted by name */
export async function probeServers(
  config: McpServersConfig,
  names: string[]
): Promise<ServerProbe[]> {
  const limit = getConcurrencyLimit();
  debug(`Probing ${names.length} servers with concurrency ${limit}`);
  const probes = await processWithConcurrency(names, (name) => probeServer(config, name), limit);
  return probes.toSorted((a, b) => a.name.localeCompare(b.name));
}

/** A short status for a probe: ok, auth required, or the error */
export function probeStatus(probe: ServerProbe): string {
  if (!probe.error) return 'ok';
  if (probe.errorCode === ErrorCode.AUTH_ERROR) return 'auth required';
  return `error: ${probe.error.replace(/\s+/g, ' ').trim()}`;
}

/** Warn on stderr about servers that failed, with the auth hint where it applies */
export function warnFailedProbes(probes: ServerProbe[]): void {
  const failed = probes.filter((probe) => probe.error);
  if (failed.length === 0) return;
  console.error(
    `Warning: ${failed.length} server(s) failed to connect: ${failed.map((p) => p.name).join(', ')}`
  );
  for (const probe of failed) {
    if (probe.errorCode === ErrorCode.AUTH_ERROR) {
      console.error(`  Run 'mcp auth login ${probe.name}' to authenticate`);
    }
  }
}

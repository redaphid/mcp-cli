/**
 * `mcp inspect <server>|<server>/<tool>`: JSON details, like docker inspect
 */

import { type McpConnection, safeClose } from '../client.js';
import { listServerNames } from '../config.js';
import {
  ErrorCode,
  formatCliError,
  serverConnectionError,
  serverNotFoundError,
  toolNotFoundError,
} from '../errors.js';
import { formatObject } from '../output.js';
import { redactConfig } from '../redact.js';
import {
  type CommandOptions,
  connect,
  exitWith,
  getServerConfigOrExit,
  loadConfigOrExit,
  probeServer,
  probeStatus,
  transportOf,
} from './shared.js';

export interface InspectTarget {
  server: string;
  tool?: string;
}

/** Split `server/tool` (the tool part may itself contain slashes) */
export function parseTarget(target: string): InspectTarget {
  const slash = target.indexOf('/');
  if (slash === -1) return { server: target };
  return { server: target.slice(0, slash), tool: target.slice(slash + 1) || undefined };
}

async function inspectServer(serverName: string, options: CommandOptions): Promise<void> {
  const config = await loadConfigOrExit(options.configPath);
  const entry = config.servers[serverName];
  if (!entry) exitWith(serverNotFoundError(serverName, listServerNames(config)));

  const details: Record<string, unknown> = {
    name: entry.name,
    scope: entry.scope,
    source: entry.path,
    status: entry.status,
    ...(entry.reason ? { reason: entry.reason } : {}),
    transport: transportOf(entry.config),
    ...(entry.config ? { config: redactConfig(entry.config, options.showSecrets) } : {}),
  };
  const shadowed = config.shadowed.filter((other) => other.name === serverName);
  if (shadowed.length > 0) {
    details.shadows = shadowed.map((other) => ({ scope: other.scope, source: other.path }));
  }

  if (entry.status === 'enabled') {
    const probe = await probeServer(config, serverName, { details: true });
    details.status = probeStatus(probe);
    if (probe.error) {
      details.error = probe.error;
      process.exitCode =
        probe.errorCode === ErrorCode.AUTH_ERROR ? ErrorCode.AUTH_ERROR : ErrorCode.NETWORK_ERROR;
    } else {
      if (probe.summary?.era) details.era = probe.summary.era;
      if (probe.summary?.protocolVersion) details.protocolVersion = probe.summary.protocolVersion;
      if (probe.summary?.serverInfo) details.serverInfo = probe.summary.serverInfo;
      if (probe.summary?.capabilities) details.capabilities = probe.summary.capabilities;
      if (probe.instructions) details.instructions = probe.instructions;
      if (probe.skillCount !== undefined) details.skillCount = probe.skillCount;
      details.tools = probe.tools;
    }
  }

  console.log(formatObject(details, options.format));
  if (details.status === 'auth required') {
    console.error(`Run 'mcp auth login ${serverName}' to authenticate`);
  }
}

async function inspectTool(
  serverName: string,
  toolName: string,
  options: CommandOptions
): Promise<void> {
  const config = await loadConfigOrExit(options.configPath);
  getServerConfigOrExit(config, serverName);

  let connection: McpConnection;
  try {
    connection = await connect(config, serverName);
  } catch (error) {
    if ((error as { code?: ErrorCode }).code === ErrorCode.AUTH_ERROR) {
      console.error((error as Error).message);
      process.exit(ErrorCode.AUTH_ERROR);
    }
    exitWith(serverConnectionError(serverName, (error as Error).message));
  }

  try {
    const tools = await connection.listTools();
    const tool = tools.find((t) => t.name === toolName);
    if (!tool) {
      console.error(
        formatCliError(
          toolNotFoundError(
            toolName,
            serverName,
            tools.map((t) => t.name)
          )
        )
      );
      process.exitCode = ErrorCode.CLIENT_ERROR;
      return;
    }
    console.log(formatObject({ server: serverName, ...tool }, options.format));
  } catch (error) {
    if ((error as { code?: ErrorCode }).code === ErrorCode.AUTH_ERROR) {
      console.error((error as Error).message);
      process.exitCode = ErrorCode.AUTH_ERROR;
      return;
    }
    throw error;
  } finally {
    await safeClose(connection.close);
  }
}

export async function inspectCommand(
  target: InspectTarget,
  options: CommandOptions
): Promise<void> {
  if (target.tool) return inspectTool(target.server, target.tool, options);
  return inspectServer(target.server, options);
}

/**
 * `mcp tool ls [server...]`: one row per tool
 */

import type { ToolInfo } from '../client.js';
import { listServerNames } from '../config.js';
import { ErrorCode } from '../errors.js';
import { type Column, formatRows, oneLine } from '../output.js';
import {
  type CommandOptions,
  type ServerProbe,
  getServerConfigOrExit,
  loadConfigOrExit,
  probeServers,
  warnFailedProbes,
} from './shared.js';

export interface ToolRow {
  server: string;
  name: string;
  description?: string;
  inputSchema: ToolInfo['inputSchema'];
}

const COLUMNS: Column<ToolRow>[] = [
  { header: 'SERVER', value: (row) => row.server },
  { header: 'TOOL', value: (row) => row.name },
  { header: 'DESCRIPTION', value: (row) => oneLine(row.description), truncate: 70 },
];

export function toolRows(probes: ServerProbe[]): ToolRow[] {
  return probes.flatMap((probe) =>
    probe.tools.map((tool) => ({
      server: probe.name,
      name: tool.name,
      description: tool.description,
      inputSchema: tool.inputSchema,
    }))
  );
}

/** Print tool rows: table, JSON, template, or `server/tool` per line with -q */
export function printToolRows(rows: ToolRow[], options: CommandOptions): void {
  if (options.quiet) {
    if (rows.length > 0) console.log(rows.map((row) => `${row.server}/${row.name}`).join('\n'));
    return;
  }
  console.log(formatRows(rows, COLUMNS, options));
}

export async function toolLsCommand(servers: string[], options: CommandOptions): Promise<void> {
  const config = await loadConfigOrExit(options.configPath);
  // Named servers must exist and be runnable; fail fast before connecting
  for (const name of servers) getServerConfigOrExit(config, name);

  const probes = await probeServers(config, servers.length > 0 ? servers : listServerNames(config));
  warnFailedProbes(probes);
  printToolRows(toolRows(probes), options);

  if (servers.length > 0 && probes.every((probe) => probe.error)) {
    process.exitCode = probes.some((probe) => probe.errorCode === ErrorCode.AUTH_ERROR)
      ? ErrorCode.AUTH_ERROR
      : ErrorCode.NETWORK_ERROR;
  }
}

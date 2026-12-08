/**
 * `mcp ls` / `mcp server ls`: one row per configured server
 */

import { type ServerEntry, listServerNames } from '../config.js';
import { configSearchError, formatCliError } from '../errors.js';
import { type Column, formatRows } from '../output.js';
import {
  type CommandOptions,
  type ServerProbe,
  loadConfigOrExit,
  probeServers,
  probeStatus,
  transportOf,
} from './shared.js';

export interface ServerRow {
  name: string;
  scope: string;
  source: string;
  transport: string;
  /** Tool count, once connected */
  tools?: number;
  status: string;
  /** Why a server is disabled, unapproved or skipped, or its connection error */
  reason?: string;
}

const COLUMNS: Column<ServerRow>[] = [
  { header: 'NAME', value: (row) => row.name },
  { header: 'SCOPE', value: (row) => row.scope },
  { header: 'TRANSPORT', value: (row) => row.transport },
  { header: 'TOOLS', value: (row) => (row.tools === undefined ? '-' : String(row.tools)) },
  { header: 'STATUS', value: (row) => row.status, truncate: 60 },
];

function serverRow(entry: ServerEntry, probe?: ServerProbe): ServerRow {
  const row: ServerRow = {
    name: entry.name,
    scope: entry.scope,
    source: entry.path,
    transport: transportOf(entry.config),
    status: entry.status,
  };
  if (entry.reason) row.reason = entry.reason;
  if (probe) {
    row.status = probeStatus(probe);
    if (probe.error) row.reason = probe.error;
    else row.tools = probe.tools.length;
  }
  return row;
}

export async function serverLsCommand(options: CommandOptions): Promise<void> {
  const config = await loadConfigOrExit(options.configPath);
  const entries = Object.values(config.servers)
    .filter((entry) => options.all || entry.status === 'enabled')
    .toSorted((a, b) => a.name.localeCompare(b.name));

  if (Object.keys(config.servers).length === 0) {
    console.error(formatCliError(configSearchError()));
  }

  if (options.quiet) {
    if (entries.length > 0) console.log(entries.map((entry) => entry.name).join('\n'));
    return;
  }

  const enabled = new Set(listServerNames(config));
  const probes = await probeServers(
    config,
    entries.filter((entry) => enabled.has(entry.name)).map((entry) => entry.name)
  );
  const byName = new Map(probes.map((probe) => [probe.name, probe]));
  const rows = entries.map((entry) => serverRow(entry, byName.get(entry.name)));
  if (options.all) {
    // A higher-scope entry that cannot run does not hide a working one; show it too
    for (const entry of config.shadowed) {
      if (entry.status !== 'unapproved' && entry.status !== 'skipped') continue;
      const row = serverRow(entry);
      row.status = `${entry.status}, shadowed by ${config.servers[entry.name].scope}`;
      rows.push(row);
    }
    rows.sort((a, b) => a.name.localeCompare(b.name));
  }

  console.log(formatRows(rows, COLUMNS, options));

  if (!options.format) {
    for (const probe of probes) {
      if (probeStatus(probe) === 'auth required') {
        console.error(`Run 'mcp auth login ${probe.name}' to authenticate ${probe.name}`);
      }
    }
    const hidden = Object.keys(config.servers).length - entries.length;
    if (hidden > 0) {
      console.error(`(${hidden} disabled, unapproved or skipped server(s) hidden; use -a to show)`);
    }
  }
}

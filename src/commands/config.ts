/**
 * `mcp config`: where servers come from (files searched, each server's source)
 */

import type { ServerEntry } from '../config.js';
import { formatObject, formatTable } from '../output.js';
import { type CommandOptions, loadConfigOrExit } from './shared.js';

interface SourceRow {
  name: string;
  scope: string;
  status: string;
  reason?: string;
  source: string;
}

function sourceRow(entry: ServerEntry, status = entry.status as string): SourceRow {
  return {
    name: entry.name,
    scope: entry.scope,
    status,
    ...(entry.reason ? { reason: entry.reason } : {}),
    source: entry.path,
  };
}

export async function configCommand(options: CommandOptions): Promise<void> {
  const config = await loadConfigOrExit(options.configPath);

  const winners = Object.values(config.servers);
  const rows = [
    ...winners.map((entry) => sourceRow(entry)),
    ...config.shadowed.map((entry) =>
      sourceRow(entry, `${entry.status}, shadowed by ${config.servers[entry.name].scope}`)
    ),
  ].toSorted((a, b) => a.name.localeCompare(b.name));

  if (options.format) {
    console.log(formatObject({ servers: rows, searched: config.searched }, options.format));
    return;
  }

  console.log(
    formatTable(rows, [
      { header: 'NAME', value: (row) => row.name },
      { header: 'SCOPE', value: (row) => row.scope },
      { header: 'STATUS', value: (row) => row.status },
      { header: 'SOURCE', value: (row) => row.source },
    ])
  );
  console.log('');
  console.log(
    formatTable(config.searched, [
      { header: 'ROLE', value: (file) => file.role },
      {
        header: 'FOUND',
        value: (file) =>
          file.error
            ? `error: ${file.error}`
            : file.found
              ? file.note
                ? `yes (${file.note})`
                : 'yes'
              : 'no',
      },
      { header: 'FILE', value: (file) => file.path },
    ])
  );
  console.log('');
  console.log('Precedence on a name clash: local > project > user > file (mcp_servers.json)');
}

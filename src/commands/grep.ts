/**
 * `mcp grep <pattern>`: search tool names across servers
 */

import { listServerNames } from '../config.js';
import { type CommandOptions, loadConfigOrExit, probeServers, warnFailedProbes } from './shared.js';
import { printToolRows, toolRows } from './tools.js';

/**
 * Convert glob pattern to regex
 * Handles: * (any chars), ? (single char), ** (globstar)
 *
 * Examples:
 * - "*file*" matches "read_file", "file_utils"
 * - "**test**" matches "test", "my_test_tool", "testing"
 * - "server/*" matches "server/tool" but not "server/sub/tool"
 * - "server/**" matches "server/tool" and "server/sub/tool"
 */
export function globToRegex(pattern: string): RegExp {
  let escaped = '';
  let i = 0;

  while (i < pattern.length) {
    const char = pattern[i];

    if (char === '*' && pattern[i + 1] === '*') {
      // ** (globstar) - match anything including slashes (zero or more chars)
      escaped += '.*';
      i += 2;
      // Skip any immediately following * (e.g., *** becomes .*)
      while (pattern[i] === '*') {
        i++;
      }
    } else if (char === '*') {
      // * - match any chars except slash (zero or more)
      escaped += '[^/]*';
      i += 1;
    } else if (char === '?') {
      // ? - match single char (not slash)
      escaped += '[^/]';
      i += 1;
    } else if ('[.+^${}()|\\]'.includes(char)) {
      // Escape special regex chars
      escaped += `\\${char}`;
      i += 1;
    } else {
      escaped += char;
      i += 1;
    }
  }

  return new RegExp(`^${escaped}$`, 'i');
}

export async function grepCommand(pattern: string, options: CommandOptions): Promise<void> {
  const config = await loadConfigOrExit(options.configPath);
  const regex = globToRegex(pattern);

  const probes = await probeServers(config, listServerNames(config));
  warnFailedProbes(probes);

  // Match against tool name only (not server name or description)
  const rows = toolRows(probes).filter((row) => regex.test(row.name));

  if (rows.length === 0 && !options.format && !options.quiet) {
    console.log(`No tools found matching "${pattern}"`);
    console.log('  Tip: Pattern matches tool names only (not server names)');
    console.log(`  Tip: Use '*' for wildcards, e.g. '*file*' or 'read_*'`);
    console.log(`  Tip: Run 'mcp tool ls' to list all available tools`);
    return;
  }

  printToolRows(rows, options);
}

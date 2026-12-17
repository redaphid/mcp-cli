/**
 * Output formatting utilities
 */

import { type Skill, skillBoard, skillRef } from './skills.js';

// ANSI color codes
const colors = {
  reset: '\x1b[0m',
  bold: '\x1b[1m',
  dim: '\x1b[2m',
  cyan: '\x1b[36m',
  green: '\x1b[32m',
};

/**
 * Check if output should be colorized
 */
function shouldColorize(): boolean {
  return process.stdout.isTTY && !process.env.NO_COLOR;
}

/**
 * Apply color if terminal supports it; `enabled` lets a caller opt out for byte estimates
 */
function color(text: string, colorCode: string, enabled = shouldColorize()): string {
  if (!enabled) return text;
  return `${colorCode}${text}${colors.reset}`;
}

// ============================================================================
// Tables and --format
// ============================================================================

export interface Column<Row> {
  header: string;
  value: (row: Row) => string;
  /** Truncate to this many characters unless --no-trunc */
  truncate?: number;
}

/** First line of a text, whitespace collapsed */
export function oneLine(text: string | undefined): string {
  return (text ?? '').split('\n')[0].replace(/\s+/g, ' ').trim();
}

/** Shorten to `max` characters, ending in an ellipsis */
export function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/**
 * Docker-style table: upper-case headers, columns padded and separated by three spaces
 */
export function formatTable<Row>(rows: Row[], columns: Column<Row>[], noTrunc = false): string {
  const cells = rows.map((row) =>
    columns.map((column) => {
      const value = column.value(row);
      return column.truncate && !noTrunc ? truncate(value, column.truncate) : value;
    })
  );
  const widths = columns.map((column, i) =>
    Math.max(column.header.length, ...cells.map((line) => line[i].length))
  );
  const render = (line: string[]) =>
    line
      .map((cell, i) => (i === line.length - 1 ? cell : cell.padEnd(widths[i])))
      .join('   ')
      .trimEnd();
  return [render(columns.map((column) => column.header)), ...cells.map(render)].join('\n');
}

/** Read a dotted field path (`a.b.0`) from a value */
export function getPath(value: unknown, path: string): unknown {
  let current = value;
  for (const key of path.split('.').filter(Boolean)) {
    if (current === null || typeof current !== 'object') return undefined;
    current = (current as Record<string, unknown>)[key];
  }
  return current;
}

function renderValue(value: unknown): string {
  if (value === undefined || value === null) return '';
  return typeof value === 'string' ? value : JSON.stringify(value);
}

/**
 * Apply a --format template to a value: `{{.field.path}}` placeholders, as in
 * docker's Go templates (field paths only), or a bare field path such as `name`
 */
export function applyTemplate(template: string, value: unknown): string {
  if (!template.includes('{{')) return renderValue(getPath(value, template.replace(/^\./, '')));
  return template.replace(/\{\{\s*\.?([\w.-]*)\s*\}\}/g, (_match, path: string) =>
    renderValue(getPath(value, path))
  );
}

/**
 * Print rows as a table (default), JSON (`--format json`) or a per-row template
 */
export function formatRows<Row>(
  rows: Row[],
  columns: Column<Row>[],
  options: { format?: string; noTrunc?: boolean }
): string {
  const { format } = options;
  if (format === 'json') return formatJson(rows);
  if (format && format !== 'table') return rows.map((row) => applyTemplate(format, row)).join('\n');
  return formatTable(rows, columns, options.noTrunc);
}

/**
 * Print one object as JSON (default) or through a template
 */
export function formatObject(value: unknown, format?: string): string {
  if (!format || format === 'json') return formatJson(value);
  return applyTemplate(format, value);
}

// ============================================================================
// Skills
// ============================================================================

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatSkillFiles(skill: Skill): string {
  if (skill.resources === 'dynamic') return 'dynamic';

  const count = skill.resources.length;
  const size = skill.resources.reduce((total, resource) => total + resource.size, 0);
  return `${count} ${count === 1 ? 'file' : 'files'}, ${formatBytes(size)}`;
}

/**
 * The two lines `skill ls` prints for one skill. `colorize` defaults to the terminal
 * state; a byte-cost estimate passes `false` so it reads the plain, piped text a model sees.
 */
export function formatSkillEntry(
  skill: Skill,
  withFiles = false,
  colorize = shouldColorize()
): string {
  const description = skill.frontmatter.description.replace(/\s+/g, ' ').trim();
  const board = skillBoard(skill);
  const files = withFiles
    ? ` (${board ? `board ${board}, ` : ''}${formatSkillFiles(skill)})`
    : board
      ? ` (board ${board})`
      : '';
  return [
    `  • ${color(skillRef(skill), colors.green, colorize)} - ${description}`,
    `    ${color(`${skill.uri}${files}`, colors.dim, colorize)}`,
  ].join('\n');
}

/**
 * Format skills grouped by server; `withFiles` adds file count and total size
 */
export function formatSkillList(
  servers: Array<{ name: string; skills: Skill[] }>,
  withFiles: boolean
): string {
  const lines: string[] = [];

  for (const server of servers) {
    lines.push(color(server.name, colors.bold + colors.cyan));

    if (server.skills.length === 0) {
      lines.push(`  ${color('(no skills listed)', colors.dim)}`);
    }

    for (const skill of server.skills) {
      lines.push(formatSkillEntry(skill, withFiles));
    }

    lines.push('');
  }

  return lines.join('\n').trimEnd();
}

// ============================================================================
// Tool results
// ============================================================================

/**
 * Format tool call result
 */
export function formatToolResult(result: unknown): string {
  if (typeof result === 'object' && result !== null) {
    const r = result as { content?: Array<{ type: string; text?: string }> };

    // Handle MCP tool result format
    if (r.content && Array.isArray(r.content)) {
      const textParts = r.content.filter((c) => c.type === 'text' && c.text).map((c) => c.text);

      if (textParts.length > 0) {
        return textParts.join('\n');
      }
    }
  }

  // Fallback to JSON
  return JSON.stringify(result, null, 2);
}

/**
 * Format as JSON
 */
export function formatJson(data: unknown): string {
  return JSON.stringify(data, null, 2);
}

/**
 * Format error message
 */
export function formatError(message: string): string {
  return color(`Error: ${message}`, '\x1b[31m'); // Red
}

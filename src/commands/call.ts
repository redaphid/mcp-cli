/**
 * `mcp call <server> <tool> [json|-]`: execute a tool
 *
 * Output behavior:
 * - Default: Raw text content to stdout (CLI-friendly)
 * - Errors always go to stderr
 */

import { type McpConnection, getTimeoutMs, safeClose } from '../client.js';
import {
  ErrorCode,
  formatCliError,
  invalidJsonArgsError,
  serverConnectionError,
  toolExecutionError,
  toolNotFoundError,
} from '../errors.js';
import { formatToolResult } from '../output.js';
import { type CommandOptions, connect, getServerConfigOrExit, loadConfigOrExit } from './shared.js';

export interface CallTarget {
  server: string;
  tool: string;
  /** Inline JSON arguments; '-' reads stdin; undefined reads stdin when it is piped */
  json?: string;
}

async function readStdin(): Promise<string> {
  // Read from stdin with timeout - use timer cleanup to prevent memory leak
  const timeoutMs = getTimeoutMs();
  const chunks: Buffer[] = [];
  let timeoutId: ReturnType<typeof setTimeout> | undefined;

  const readPromise = (async () => {
    for await (const chunk of process.stdin) {
      chunks.push(chunk);
    }
    return Buffer.concat(chunks).toString('utf-8').trim();
  })();

  const timeoutPromise = new Promise<string>((_, reject) => {
    timeoutId = setTimeout(
      () => reject(new Error(`stdin read timed out after ${timeoutMs}ms`)),
      timeoutMs
    );
  });

  try {
    return await Promise.race([readPromise, timeoutPromise]);
  } finally {
    if (timeoutId) clearTimeout(timeoutId);
  }
}

function parseJson(jsonString: string): Record<string, unknown> {
  if (!jsonString) return {};
  try {
    return JSON.parse(jsonString);
  } catch (e) {
    // oxlint-disable-next-line eslint/preserve-caught-error -- parse message is already in the error details; the cause adds nothing
    throw new Error(formatCliError(invalidJsonArgsError(jsonString, (e as Error).message)));
  }
}

/**
 * Parse `--arg key=value` pairs. A value that parses as JSON is used as JSON
 * (`n=5` is a number, `on=true` a boolean); anything else is a string.
 */
export function parseArgPairs(pairs: string[]): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const pair of pairs) {
    const eq = pair.indexOf('=');
    if (eq <= 0) {
      throw new Error(
        formatCliError({
          code: ErrorCode.CLIENT_ERROR,
          type: 'INVALID_ARGUMENT',
          message: `Invalid --arg: ${JSON.stringify(pair)}`,
          suggestion: `Use --arg key=value, e.g. --arg path=./README.md`,
        })
      );
    }
    const key = pair.slice(0, eq);
    const raw = pair.slice(eq + 1);
    try {
      result[key] = JSON.parse(raw);
    } catch {
      result[key] = raw;
    }
  }
  return result;
}

/**
 * Resolve tool arguments from inline JSON, stdin, and --arg pairs (which win)
 */
async function resolveArgs(
  json: string | undefined,
  argPairs: string[]
): Promise<Record<string, unknown>> {
  let base: Record<string, unknown> = {};
  if (json !== undefined && json !== '-') {
    base = parseJson(json);
  } else if (json === '-' || (argPairs.length === 0 && !process.stdin.isTTY)) {
    base = parseJson(await readStdin());
  }

  return { ...base, ...parseArgPairs(argPairs) };
}

export async function callCommand(target: CallTarget, options: CommandOptions): Promise<void> {
  const { server: serverName, tool: toolName } = target;
  const config = await loadConfigOrExit(options.configPath);
  getServerConfigOrExit(config, serverName);

  let args: Record<string, unknown>;
  try {
    args = await resolveArgs(target.json, options.argPairs);
  } catch (error) {
    console.error((error as Error).message);
    process.exit(ErrorCode.CLIENT_ERROR);
  }

  let connection: McpConnection;

  try {
    connection = await connect(config, serverName);
  } catch (error) {
    if ((error as { code?: ErrorCode }).code === ErrorCode.AUTH_ERROR) {
      console.error((error as Error).message);
      process.exit(ErrorCode.AUTH_ERROR);
    }
    console.error(formatCliError(serverConnectionError(serverName, (error as Error).message)));
    process.exit(ErrorCode.NETWORK_ERROR);
  }

  try {
    const result = await connection.callTool(toolName, args);

    // Extract text content from MCP response for CLI-friendly output
    console.log(formatToolResult(result));
  } catch (error) {
    if ((error as { code?: ErrorCode }).code === ErrorCode.AUTH_ERROR) {
      console.error((error as Error).message);
      process.exit(ErrorCode.AUTH_ERROR);
    }
    // Try to get available tools for better error message
    let availableTools: string[] | undefined;
    try {
      const tools = await connection.listTools();
      availableTools = tools.map((t) => t.name);
    } catch {
      // Ignore - we'll show error without tool list
    }

    const errMsg = (error as Error).message;
    // Check if it's a "tool not found" type error
    if (errMsg.includes('not found') || errMsg.includes('unknown tool')) {
      console.error(formatCliError(toolNotFoundError(toolName, serverName, availableTools)));
    } else {
      console.error(formatCliError(toolExecutionError(toolName, serverName, errMsg)));
    }
    process.exit(ErrorCode.SERVER_ERROR);
  } finally {
    await safeClose(connection.close);
  }
}

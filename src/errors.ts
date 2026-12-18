/**
 * Enhanced error handling with actionable messages for LLM recovery
 *
 * Each error includes:
 * - What went wrong (error type)
 * - Why it failed (details)
 * - How to fix it (recovery suggestions)
 */

/**
 * Error codes matching exit codes
 */
export enum ErrorCode {
  CLIENT_ERROR = 1, // Invalid arguments, config issues
  SERVER_ERROR = 2, // Tool execution failed
  NETWORK_ERROR = 3, // Connection failed
  AUTH_ERROR = 4, // Authentication failed
}

/**
 * Structured error for CLI output
 */
export interface CliError {
  code: ErrorCode;
  type: string;
  message: string;
  details?: string;
  suggestion?: string;
}

/**
 * Format a CLI error for stderr output
 */
export function formatCliError(error: CliError): string {
  const lines: string[] = [];

  lines.push(`Error [${error.type}]: ${error.message}`);

  if (error.details) {
    lines.push(`  Details: ${error.details}`);
  }

  if (error.suggestion) {
    lines.push(`  Suggestion: ${error.suggestion}`);
  }

  return lines.join('\n');
}

// ============================================================================
// Config Errors
// ============================================================================

export function configNotFoundError(path: string): CliError {
  return {
    code: ErrorCode.CLIENT_ERROR,
    type: 'CONFIG_NOT_FOUND',
    message: `Config file not found: ${path}`,
    suggestion: `Create mcp_servers.json with: { "mcpServers": { "server-name": { "command": "..." } } }`,
  };
}

export function configSearchError(): CliError {
  return {
    code: ErrorCode.CLIENT_ERROR,
    type: 'CONFIG_NOT_FOUND',
    message: 'No MCP servers found',
    details:
      'Searched Claude Code config (~/.claude.json, .mcp.json) and mcp_servers.json (./, ~/, ~/.config/mcp/)',
    suggestion:
      "Add a server with 'claude mcp add', create mcp_servers.json, or use -c/--config. Run 'mcp config' to see the paths searched",
  };
}

export function configInvalidJsonError(path: string, parseError?: string): CliError {
  return {
    code: ErrorCode.CLIENT_ERROR,
    type: 'CONFIG_INVALID_JSON',
    message: `Invalid JSON in config file: ${path}`,
    details: parseError,
    suggestion: 'Check for syntax errors: missing commas, unquoted keys, trailing commas',
  };
}

export function configMissingFieldError(path: string): CliError {
  return {
    code: ErrorCode.CLIENT_ERROR,
    type: 'CONFIG_MISSING_FIELD',
    message: `Config file missing required "mcpServers" object`,
    details: `File: ${path}`,
    suggestion: 'Config must have structure: { "mcpServers": { ... } }',
  };
}

// ============================================================================
// Server Errors
// ============================================================================

export function serverNotFoundError(serverName: string, servers: string[]): CliError {
  const available = servers.toSorted();
  const availableList = available.length > 0 ? available.join(', ') : '(none)';
  return {
    code: ErrorCode.CLIENT_ERROR,
    type: 'SERVER_NOT_FOUND',
    message: `Server "${serverName}" not found in config`,
    details: `Available servers: ${availableList}`,
    suggestion:
      available.length > 0
        ? `Use one of: ${available.map((s) => `mcp inspect ${s}`).join(', ')}`
        : `Add server to mcp_servers.json: { "mcpServers": { "${serverName}": { ... } } }`,
  };
}

export function serverDisabledError(
  serverName: string,
  source?: { path: string; reason?: string }
): CliError {
  return {
    code: ErrorCode.CLIENT_ERROR,
    type: 'SERVER_DISABLED',
    message: `Server "${serverName}" is disabled in config`,
    details: source ? `${source.reason ?? '"enabled": false'} (${source.path})` : undefined,
    suggestion: source?.reason
      ? `Re-enable "${serverName}" in Claude Code (/mcp) to use it`
      : `Remove "enabled": false from "${serverName}" in its config to use it`,
  };
}

export function serverUnavailableError(
  serverName: string,
  source: { path: string; status: string; reason?: string }
): CliError {
  return {
    code: ErrorCode.CLIENT_ERROR,
    type: source.status === 'unapproved' ? 'SERVER_UNAPPROVED' : 'SERVER_SKIPPED',
    message: `Server "${serverName}" cannot be used (${source.status})`,
    details: `${source.reason ?? 'unknown reason'} (${source.path})`,
    suggestion: `Run 'mcp config' to see where each server comes from`,
  };
}

export function serverConnectionError(serverName: string, cause: string): CliError {
  // Detect common error patterns
  let suggestion = 'Check server configuration and ensure the server process can start';

  if (cause.includes('ENOENT') || cause.includes('not found')) {
    suggestion =
      'Command not found. Install the MCP server: npx -y @modelcontextprotocol/server-<name>';
  } else if (cause.includes('ECONNREFUSED')) {
    suggestion = 'Server refused connection. Check if the server is running and URL is correct';
  } else if (cause.includes('ETIMEDOUT') || cause.includes('timeout')) {
    suggestion = 'Connection timed out. Check network connectivity and server availability';
  } else if (cause.includes('401') || cause.includes('Unauthorized')) {
    suggestion = 'Authentication required. Add Authorization header to config';
  } else if (cause.includes('403') || cause.includes('Forbidden')) {
    suggestion = 'Access forbidden. Check credentials and permissions';
  }

  return {
    code: ErrorCode.NETWORK_ERROR,
    type: 'SERVER_CONNECTION_FAILED',
    message: `Failed to connect to server "${serverName}"`,
    details: cause,
    suggestion,
  };
}

// ============================================================================
// Tool Errors
// ============================================================================

export function toolNotFoundError(
  toolName: string,
  serverName: string,
  availableTools?: string[]
): CliError {
  const toolList = availableTools?.slice(0, 5).join(', ') || '';
  const moreCount =
    availableTools && availableTools.length > 5 ? ` (+${availableTools.length - 5} more)` : '';

  return {
    code: ErrorCode.CLIENT_ERROR,
    type: 'TOOL_NOT_FOUND',
    message: `Tool "${toolName}" not found in server "${serverName}"`,
    details: availableTools ? `Available tools: ${toolList}${moreCount}` : undefined,
    suggestion: `Run 'mcp tool ls ${serverName}' to see all available tools`,
  };
}

export function toolExecutionError(toolName: string, serverName: string, cause: string): CliError {
  let suggestion = 'Check tool arguments match the expected schema';

  // Detect common MCP error patterns
  if (cause.includes('validation') || cause.includes('invalid_type')) {
    suggestion = `Run 'mcp inspect ${serverName}/${toolName}' to see the input schema, then fix arguments`;
  } else if (cause.includes('required')) {
    suggestion = `Missing required argument. Run 'mcp inspect ${serverName}/${toolName}' to see required fields`;
  } else if (cause.includes('permission') || cause.includes('denied')) {
    suggestion = 'Permission denied. Check file/resource permissions';
  } else if (cause.includes('not found') || cause.includes('ENOENT')) {
    suggestion = 'Resource not found. Verify the path or identifier exists';
  }

  return {
    code: ErrorCode.SERVER_ERROR,
    type: 'TOOL_EXECUTION_FAILED',
    message: `Tool "${toolName}" execution failed`,
    details: cause,
    suggestion,
  };
}

export function toolDisabledError(toolName: string, serverName: string): CliError {
  return {
    code: ErrorCode.CLIENT_ERROR,
    type: 'TOOL_DISABLED',
    message: `Tool "${toolName}" is disabled by configuration`,
    details: `Server "${serverName}" has allowedTools/disabledTools filtering configured`,
    suggestion: `Check your mcp_servers.json config. Remove "${toolName}" from disabledTools or add it to allowedTools.`,
  };
}

// ============================================================================
// Skill Errors
// ============================================================================

export function skillsNotSupportedError(serverName: string): CliError {
  return {
    code: ErrorCode.CLIENT_ERROR,
    type: 'SKILLS_NOT_SUPPORTED',
    message: `Server "${serverName}" does not advertise the skills extension`,
    suggestion: `Read the resource without verification: mcp resource cat ${serverName} <uri>`,
  };
}

export function skillNotFoundError(
  skill: string,
  serverName: string,
  available: string[]
): CliError {
  return {
    code: ErrorCode.CLIENT_ERROR,
    type: 'SKILL_NOT_FOUND',
    message: `Skill "${skill}" not found in server "${serverName}"`,
    details: available.length > 0 ? `Listed skills: ${available.join(', ')}` : undefined,
    suggestion: `Run 'mcp skill ls ${serverName}' to list skills; unlisted skills can be read by their SKILL.md URI`,
  };
}

export function ambiguousSkillError(name: string, serverName: string, uris: string[]): CliError {
  return {
    code: ErrorCode.CLIENT_ERROR,
    type: 'AMBIGUOUS_SKILL',
    message: `Skill name "${name}" matches ${uris.length} skills in server "${serverName}"`,
    details: `Matching URIs: ${uris.join(', ')}`,
    suggestion: `Use the URI instead: mcp skill cat ${serverName} <uri>`,
  };
}

export function skillVerificationError(serverName: string, cause: string): CliError {
  return {
    code: ErrorCode.SERVER_ERROR,
    type: 'SKILL_VERIFICATION_FAILED',
    message: `Skill content from server "${serverName}" failed verification`,
    details: cause,
    suggestion: 'Do not use this content; the server sent a file that differs from its skill entry',
  };
}

export function skillsListError(serverName: string, cause: string): CliError {
  return {
    code: ErrorCode.SERVER_ERROR,
    type: 'SKILLS_LIST_FAILED',
    message: `Failed to list skills from server "${serverName}"`,
    details: cause,
  };
}

export function resourceReadError(serverName: string, uri: string, cause: string): CliError {
  return {
    code: ErrorCode.SERVER_ERROR,
    type: 'RESOURCE_READ_FAILED',
    message: `Failed to read "${uri}" from server "${serverName}"`,
    details: cause,
  };
}

// ============================================================================
// Primitive Errors (resources, prompts, completion, logging, ping)
// ============================================================================

/** Where each capability is defined in the 2025-11-25 spec, for the error text */
const CAPABILITY_FEATURE: Record<string, string> = {
  resources: 'resources',
  'resources.subscribe': 'resource subscriptions',
  prompts: 'prompts',
  completions: 'argument completion',
  logging: 'logging',
};

export function capabilityNotAdvertisedError(
  serverName: string,
  capability: string,
  method: string
): CliError {
  return {
    code: ErrorCode.CLIENT_ERROR,
    type: 'CAPABILITY_NOT_ADVERTISED',
    message: `Server "${serverName}" does not advertise the ${capability} capability`,
    details: `Not sending ${method}: a client uses only the capabilities a server declares in initialize, and this server declares no ${CAPABILITY_FEATURE[capability] ?? capability}`,
    suggestion: `Run 'mcp server inspect ${serverName}' to see what it advertises`,
  };
}

export function methodRemovedError(
  serverName: string,
  protocolVersion: string,
  method: string,
  replacement: string
): CliError {
  return {
    code: ErrorCode.CLIENT_ERROR,
    type: 'METHOD_NOT_IN_REVISION',
    message: `Server "${serverName}" speaks MCP ${protocolVersion}, which has no ${method}`,
    details: `Not sending ${method}: ${replacement}`,
  };
}

export function primitiveRequestError(serverName: string, method: string, cause: string): CliError {
  return {
    code: ErrorCode.SERVER_ERROR,
    type: 'REQUEST_FAILED',
    message: `${method} failed on server "${serverName}"`,
    details: cause,
  };
}

export function streamTimeoutError(
  serverName: string,
  seen: number,
  wanted: number,
  ms: number
): CliError {
  return {
    code: ErrorCode.CLIENT_ERROR,
    type: 'STREAM_TIMEOUT',
    message: `Saw ${seen} of ${wanted} updates from server "${serverName}" in ${ms} ms`,
    suggestion: 'Raise --timeout, or lower --count',
  };
}

export function invalidPromptArgsError(cause: string): CliError {
  return {
    code: ErrorCode.CLIENT_ERROR,
    type: 'INVALID_PROMPT_ARGUMENTS',
    message: `Invalid prompt arguments: ${cause}`,
    suggestion: `Pass key=value words, one JSON object of strings, or --arg key=value`,
  };
}

export function invalidProtocolError(message: string): CliError {
  return {
    code: ErrorCode.CLIENT_ERROR,
    type: 'INVALID_PROTOCOL',
    message,
    suggestion: 'Unset MCP_PROTOCOL for the initialize handshake (2025-11-25)',
  };
}

export function invalidLogLevelError(level: string, levels: string[]): CliError {
  return {
    code: ErrorCode.CLIENT_ERROR,
    type: 'INVALID_LOG_LEVEL',
    message: `Unknown log level "${level}"`,
    details: `Levels (RFC 5424, least severe first): ${levels.join(', ')}`,
  };
}

// ============================================================================
// Argument Errors
// ============================================================================

export function invalidJsonArgsError(input: string, parseError?: string): CliError {
  // Truncate long input
  const truncated = input.length > 100 ? `${input.substring(0, 100)}...` : input;

  return {
    code: ErrorCode.CLIENT_ERROR,
    type: 'INVALID_JSON_ARGUMENTS',
    message: 'Invalid JSON in tool arguments',
    details: parseError ? `Parse error: ${parseError}` : `Input: ${truncated}`,
    suggestion: `Use valid JSON: '{"path": "./file.txt"}'. Run 'mcp inspect <server>/<tool>' for the schema.`,
  };
}

export function unknownOptionError(option: string, command?: string): CliError {
  // Provide context-aware suggestions for common mistakes
  let suggestion: string;

  const optionLower = option.toLowerCase().replace(/^-+/, '').split('=')[0];

  if (['server', 's'].includes(optionLower)) {
    suggestion = `Server is a positional argument. Use 'mcp inspect <server>'`;
  } else if (['tool', 't'].includes(optionLower)) {
    suggestion = `Tool is a positional argument. Use 'mcp call <server> <tool>'`;
  } else if (['args', 'arguments', 'input', 'json'].includes(optionLower)) {
    suggestion = `Pass JSON directly: 'mcp call <server> <tool> '{"key": "value"}'', or repeat --arg key=value`;
  } else if (['pattern', 'p', 'search', 'query'].includes(optionLower)) {
    suggestion = `Use 'mcp grep "*pattern*"'`;
  } else if (['call', 'run', 'exec'].includes(optionLower)) {
    suggestion = `Use 'call' as a command, not an option: 'mcp call <server> <tool>'`;
  } else if (['info', 'inspect', 'list', 'ls', 'get'].includes(optionLower)) {
    suggestion = `Use a command, not an option: 'mcp ls' or 'mcp inspect <server>'`;
  } else {
    suggestion = `Run 'mcp ${command ? `${command} ` : ''}--help' to see valid options`;
  }

  return {
    code: ErrorCode.CLIENT_ERROR,
    type: 'UNKNOWN_OPTION',
    message: command ? `Unknown option for ${command}: ${option}` : `Unknown option: ${option}`,
    suggestion,
  };
}

export function missingArgumentError(command: string, argument: string, usage?: string): CliError {
  return {
    code: ErrorCode.CLIENT_ERROR,
    type: 'MISSING_ARGUMENT',
    message: `Missing required argument for ${command}: ${argument}`,
    suggestion: usage ? `Usage: mcp ${usage}` : `Run 'mcp ${command} --help' for usage`,
  };
}

export function invalidOptionValueError(option: string, value: string, expected: string): CliError {
  return {
    code: ErrorCode.CLIENT_ERROR,
    type: 'INVALID_OPTION_VALUE',
    message: `Invalid value for ${option}: ${JSON.stringify(value)}`,
    suggestion: `Expected ${expected}`,
  };
}

// ============================================================================
// Command Errors
// ============================================================================

/**
 * Error when user provides ambiguous command like "mcp server tool"
 */
export function ambiguousCommandError(
  serverName: string,
  toolName: string,
  hasArgs?: boolean
): CliError {
  const cmd = hasArgs
    ? `mcp call ${serverName} ${toolName} '<json>'`
    : `mcp call ${serverName} ${toolName}`;
  return {
    code: ErrorCode.CLIENT_ERROR,
    type: 'AMBIGUOUS_COMMAND',
    message: 'Ambiguous command: did you mean to call a tool or inspect it?',
    details: `Received: mcp ${serverName} ${toolName}${hasArgs ? ' ...' : ''}`,
    suggestion: `Use '${cmd}' to execute, or 'mcp inspect ${serverName}/${toolName}' to view its schema`,
  };
}

/** Words people (and LLMs) reach for, mapped to the command they meant */
const COMMAND_ALIASES: Record<string, string> = {
  execute: 'call',
  exec: 'call',
  invoke: 'call',
  info: 'inspect',
  get: 'inspect',
  show: 'inspect',
  describe: 'inspect',
  list: 'ls',
  ps: 'ls',
  servers: 'ls',
  find: 'grep',
  query: 'grep',
  skills: 'skill ls',
  read: 'resource cat',
  cat: 'resource cat',
  login: 'auth login',
  logout: 'auth logout',
};

/** Levenshtein edit distance */
export function editDistance(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let diagonal = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const above = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, diagonal + (a[i - 1] === b[j - 1] ? 0 : 1));
      diagonal = above;
    }
  }
  return row[b.length];
}

/**
 * The closest valid command for a typo or a familiar word: exact aliases first
 * (`info` → `inspect`), then the nearest command or alias by edit distance
 * (`inspct` → `inspect`, `infoo` → `info` → `inspect`)
 */
export function suggestCommand(input: string, valid: string[]): string | undefined {
  const word = input.toLowerCase();
  const targets = new Map<string, string>(valid.map((command) => [command, command]));
  for (const [alias, target] of Object.entries(COMMAND_ALIASES)) {
    if (valid.includes(target.split(' ')[0]) && !targets.has(alias)) targets.set(alias, target);
  }

  const exact = targets.get(word);
  if (exact && exact !== word) return exact;

  let best: string | undefined;
  let bestDistance = Infinity;
  for (const [candidate, target] of targets) {
    const distance = editDistance(word, candidate);
    if (distance < bestDistance) {
      best = target;
      bestDistance = distance;
    }
  }
  const limit = word.length <= 3 ? 1 : 2;
  return bestDistance <= limit ? best : undefined;
}

/**
 * Error for an unknown command or management verb, suggesting the closest one
 * @param parent - the management command (e.g. "tool") when `subcommand` is its verb
 */
export function unknownSubcommandError(
  subcommand: string,
  valid: string[],
  parent?: string
): CliError {
  const suggested = suggestCommand(subcommand, valid);
  const prefix = parent ? `mcp ${parent}` : 'mcp';

  return {
    code: ErrorCode.CLIENT_ERROR,
    type: 'UNKNOWN_SUBCOMMAND',
    message: `Unknown ${parent ? `${parent} command` : 'command'}: "${subcommand}"`,
    details: `Valid commands: ${valid.join(', ')}`,
    suggestion: suggested
      ? `Did you mean '${prefix} ${suggested}'?`
      : `Use '${prefix} --help' to see available commands`,
  };
}

/**
 * Error when too many positional arguments provided
 */
export function tooManyArgumentsError(
  command: string,
  received: number,
  max: number,
  usage?: string
): CliError {
  return {
    code: ErrorCode.CLIENT_ERROR,
    type: 'TOO_MANY_ARGUMENTS',
    message: `Too many arguments for ${command}`,
    details: `Received ${received} arguments, maximum is ${max}`,
    suggestion: usage ? `Usage: mcp ${usage}` : `Run 'mcp ${command} --help' for correct usage`,
  };
}

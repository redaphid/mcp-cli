/**
 * Docker-style command surface: a table of commands and a parser over it.
 *
 * Each command is one entry in COMMANDS: its words (`tool ls`), aliases, usage,
 * the flags it accepts, a positional-argument check, and its handler. Adding a
 * command means adding an entry; parsing, help and suggestions follow from the table.
 */

import { authCommand } from './commands/auth.js';
import { callCommand } from './commands/call.js';
import { configCommand } from './commands/config.js';
import { grepCommand } from './commands/grep.js';
import { inspectCommand, parseTarget } from './commands/inspect.js';
import {
  completeCommand,
  logCommand,
  pingCommand,
  promptGetCommand,
  promptLsCommand,
  resourceLsCommand,
  resourceTemplateLsCommand,
  resourceWatchCommand,
} from './commands/primitives.js';
import { serverLsCommand } from './commands/servers.js';
import { sessionCommand } from './commands/session.js';
import type { CommandOptions } from './commands/shared.js';
import {
  resourceCatCommand,
  skillCommand,
  skillSearchCommand,
  skillsCommand,
} from './commands/skills.js';
import { toolLsCommand } from './commands/tools.js';
import {
  type CliError,
  ambiguousCommandError,
  invalidOptionValueError,
  missingArgumentError,
  tooManyArgumentsError,
  unknownOptionError,
  unknownSubcommandError,
} from './errors.js';
import { VERSION } from './version.js';

// ============================================================================
// Flags
// ============================================================================

export type FlagKey =
  | 'config'
  | 'debug'
  | 'format'
  | 'quiet'
  | 'all'
  | 'noTrunc'
  | 'arg'
  | 'showSecrets'
  | 'output'
  | 'count'
  | 'timeout'
  | 'help'
  | 'version';

interface FlagSpec {
  names: string[];
  /** Takes a value (`--format json` or `--format=json`) */
  value?: string;
  summary: string;
}

export const FLAGS: Record<FlagKey, FlagSpec> = {
  config: { names: ['-c', '--config'], value: 'path', summary: 'Use only this config file' },
  debug: { names: ['-d', '--debug'], summary: 'Debug logging to stderr (MCP_DEBUG=1)' },
  format: {
    names: ['--format'],
    value: 'fmt',
    summary: "Output format: 'table', 'json', or a template like '{{.name}}'",
  },
  quiet: { names: ['-q', '--quiet'], summary: 'Only print names' },
  all: { names: ['-a', '--all'], summary: 'Include disabled, unapproved and skipped servers' },
  noTrunc: { names: ['--no-trunc'], summary: "Don't truncate output" },
  arg: { names: ['--arg'], value: 'key=value', summary: 'Set one tool argument (repeatable)' },
  showSecrets: { names: ['--show-secrets'], summary: 'Show header and env values' },
  output: { names: ['-o', '--output'], value: 'file', summary: 'Write the content to a file' },
  count: { names: ['--count'], value: 'n', summary: 'Exit 0 after this many updates' },
  timeout: {
    names: ['--timeout'],
    value: 'ms',
    summary: 'Stop after this long (exit 1 if --count was not reached)',
  },
  help: { names: ['-h', '--help'], summary: 'Show help' },
  version: { names: ['-v', '--version'], summary: 'Show version' },
};

/** Accepted by every command */
const GLOBAL_FLAGS: FlagKey[] = ['config', 'debug', 'help', 'version'];

const FLAG_BY_NAME = new Map<string, FlagKey>(
  (Object.entries(FLAGS) as Array<[FlagKey, FlagSpec]>).flatMap(([key, spec]) =>
    spec.names.map((name) => [name, key] as [string, FlagKey])
  )
);

export interface ParsedFlags {
  config?: string;
  debug: boolean;
  format?: string;
  quiet: boolean;
  all: boolean;
  noTrunc: boolean;
  arg: string[];
  showSecrets: boolean;
  output?: string;
  count?: string;
  timeout?: string;
  help: boolean;
  version: boolean;
}

// ============================================================================
// Commands
// ============================================================================

export interface Invocation {
  command: CommandSpec;
  /** Positional arguments after the command words */
  args: string[];
  flags: ParsedFlags;
  options: CommandOptions;
}

export interface CommandSpec {
  /** Command words, e.g. 'tool ls' */
  name: string;
  /** Other spellings, e.g. 'tools' or 'tool list' */
  aliases?: string[];
  /** Usage after `mcp `, e.g. 'tool ls [server...]' */
  usage: string;
  summary: string;
  /** Command-specific flags (globals are always accepted) */
  flags?: FlagKey[];
  /** Validate positional args; return an error to reject them */
  check?: (args: string[], command: CommandSpec) => CliError | undefined;
  /** Shown in `mcp --help` (aliased spellings are always hidden) */
  hidden?: boolean;
  run: (inv: Invocation) => Promise<void>;
}

/** Require between `min` and `max` positional args */
function count(min: number, max: number, names: string) {
  return (args: string[], command: CommandSpec): CliError | undefined => {
    if (args.length < min) {
      const missing = names.split(' ').slice(args.length, min).join(' and ');
      return missingArgumentError(command.name, missing, command.usage);
    }
    if (args.length > max)
      return tooManyArgumentsError(command.name, args.length, max, command.usage);
    return undefined;
  };
}

/** `server/tool` or `server tool`, then the rest */
export function splitServerTool(args: string[]): { server: string; tool?: string; rest: string[] } {
  const [first = '', ...others] = args;
  if (first.includes('/')) {
    const { server, tool } = parseTarget(first);
    return { server, tool, rest: others };
  }
  return { server: first, tool: others[0], rest: others.slice(1) };
}

function checkServerTool(maxRest: number) {
  return (args: string[], command: CommandSpec): CliError | undefined => {
    if (args.length === 0)
      return missingArgumentError(command.name, 'server and tool', command.usage);
    const { server, tool, rest } = splitServerTool(args);
    if (!server || !tool) return missingArgumentError(command.name, 'tool', command.usage);
    if (rest.length > maxRest) {
      return tooManyArgumentsError(
        command.name,
        args.length,
        args.length - rest.length + maxRest,
        command.usage
      );
    }
    return undefined;
  };
}

const inspectAny = async ({ args, options }: Invocation) => {
  const { server, tool } = splitServerTool(args);
  await inspectCommand({ server, tool }, options);
};

export const COMMANDS: CommandSpec[] = [
  {
    name: 'ls',
    aliases: ['server ls', 'server list', 'servers'],
    usage: 'ls [-a] [-q] [--format table|json|<template>]',
    summary: 'List servers: name, scope, transport, tool count, status',
    flags: ['all', 'quiet', 'format'],
    check: count(0, 0, ''),
    run: ({ options }) => serverLsCommand(options),
  },
  {
    name: 'server inspect',
    usage: 'server inspect <server>',
    summary: 'Show one server as JSON: source, config, tools',
    flags: ['format', 'showSecrets'],
    check: (args, command) =>
      count(1, 1, 'server')(args, command) ??
      (args[0].includes('/')
        ? missingArgumentError(command.name, 'server (not server/tool)', command.usage)
        : undefined),
    run: inspectAny,
  },
  {
    name: 'tool ls',
    aliases: ['tools', 'tool list'],
    usage: 'tool ls [server...] [-q] [--no-trunc] [--format table|json|<template>]',
    summary: 'List tools, from every server or the ones named',
    flags: ['quiet', 'noTrunc', 'format'],
    run: ({ args, options }) => toolLsCommand(args, options),
  },
  {
    name: 'tool inspect',
    usage: 'tool inspect <server>/<tool>',
    summary: "Show one tool's description and input schema as JSON",
    flags: ['format'],
    check: checkServerTool(0),
    run: inspectAny,
  },
  {
    name: 'inspect',
    usage: 'inspect <server>|<server>/<tool> [--format json|<template>]',
    summary: 'Show a server or a tool as JSON',
    flags: ['format', 'showSecrets'],
    check: (args, command) => {
      if (args.length === 0) return missingArgumentError(command.name, 'server', command.usage);
      const { rest } = splitServerTool(args);
      return rest.length > 0
        ? tooManyArgumentsError(
            command.name,
            args.length,
            args[0].includes('/') ? 1 : 2,
            command.usage
          )
        : undefined;
    },
    run: inspectAny,
  },
  {
    name: 'call',
    aliases: ['run'],
    usage: 'call <server> <tool> [json|-] [--arg key=value...]',
    summary: 'Call a tool; JSON args inline, from stdin, or as --arg pairs',
    flags: ['arg'],
    check: checkServerTool(Number.POSITIVE_INFINITY),
    run: async ({ args, options }) => {
      const { server, tool, rest } = splitServerTool(args);
      const json = rest.length > 0 ? rest.join(' ') : undefined;
      await callCommand({ server, tool: tool ?? '', json }, options);
    },
  },
  {
    name: 'grep',
    aliases: ['search'],
    usage: 'grep <pattern> [-q] [--no-trunc] [--format table|json|<template>]',
    summary: "Search tool names by glob, e.g. '*file*'",
    flags: ['quiet', 'noTrunc', 'format'],
    check: count(1, 1, 'pattern'),
    run: ({ args, options }) => grepCommand(args[0], options),
  },
  {
    name: 'skill ls',
    aliases: ['skill list'],
    usage: 'skill ls [server]',
    summary: 'List skills servers publish (MCP skills extension)',
    check: count(0, 1, 'server'),
    run: ({ args, options }) => skillsCommand({ server: args[0], configPath: options.configPath }),
  },
  {
    name: 'skill search',
    aliases: ['skill find'],
    usage: 'skill search <query> [server] [-q] [--no-trunc] [--format table|json|<template>]',
    summary: 'Rank skills by name then description (listing only, no fetch)',
    flags: ['quiet', 'noTrunc', 'format'],
    check: count(1, 2, 'query server'),
    run: ({ args, options }) =>
      skillSearchCommand({
        query: args[0],
        server: args[1],
        configPath: options.configPath,
        format: options.format,
        quiet: options.quiet,
        noTrunc: options.noTrunc,
      }),
  },
  {
    name: 'skill cat',
    usage: 'skill cat <server> <name|uri> [file]',
    summary: 'Print a verified skill file (SKILL.md, or a file relative to the skill)',
    check: count(2, 3, 'server skill file'),
    run: ({ args, options }) =>
      skillCommand({
        server: args[0],
        skill: args[1],
        file: args[2],
        configPath: options.configPath,
      }),
  },
  {
    name: 'resource ls',
    aliases: ['resources', 'resource list'],
    usage: 'resource ls <server> [-q] [--no-trunc] [--format table|json|<template>]',
    summary: 'List resources (resources/list, every page)',
    flags: ['quiet', 'noTrunc', 'format'],
    check: count(1, 1, 'server'),
    run: ({ args, options }) => resourceLsCommand(args[0], options),
  },
  {
    name: 'resource template ls',
    aliases: ['resource templates', 'resource template list'],
    usage: 'resource template ls <server> [-q] [--no-trunc] [--format table|json|<template>]',
    summary: 'List resource templates (resources/templates/list, every page)',
    flags: ['quiet', 'noTrunc', 'format'],
    check: count(1, 1, 'server'),
    run: ({ args, options }) => resourceTemplateLsCommand(args[0], options),
  },
  {
    name: 'resource cat',
    usage: 'resource cat <server> <uri> [-o file]',
    summary: 'Print a resource (unverified); -o writes it, blobs decoded, to a file',
    flags: ['output'],
    check: count(2, 2, 'server uri'),
    run: ({ args, options }) =>
      resourceCatCommand({
        server: args[0],
        uri: args[1],
        configPath: options.configPath,
        output: options.output,
      }),
  },
  {
    name: 'resource watch',
    usage: 'resource watch <server> <uri...> [--count n] [--timeout ms] [--format json]',
    summary: 'Print resource updates until Ctrl-C, --count or --timeout',
    flags: ['format', 'count', 'timeout'],
    check: count(2, Number.POSITIVE_INFINITY, 'server uri'),
    run: ({ args, options }) => resourceWatchCommand(args[0], args.slice(1), options),
  },
  {
    name: 'session',
    usage: 'session <server>',
    summary: 'Hold one connection open and drive it with JSON lines on stdin',
    check: count(1, 1, 'server'),
    run: ({ args, options }) => sessionCommand(args[0], options),
  },
  {
    name: 'prompt ls',
    aliases: ['prompts', 'prompt list'],
    usage: 'prompt ls <server> [-q] [--no-trunc] [--format table|json|<template>]',
    summary: 'List prompts and their arguments (* = required)',
    flags: ['quiet', 'noTrunc', 'format'],
    check: count(1, 1, 'server'),
    run: ({ args, options }) => promptLsCommand(args[0], options),
  },
  {
    name: 'prompt get',
    usage: 'prompt get <server> <prompt> [key=value...|json] [--arg key=value...] [--format json]',
    summary: 'Get a prompt with string arguments and print its messages',
    flags: ['arg', 'format'],
    check: checkServerTool(Number.POSITIVE_INFINITY),
    run: async ({ args, options }) => {
      const { server, tool, rest } = splitServerTool(args);
      await promptGetCommand(server, tool ?? '', rest, options);
    },
  },
  {
    name: 'complete',
    usage:
      'complete <server> <prompt|uriTemplate> <argument> [prefix] [--arg key=value...] [--format json]',
    summary: 'Complete a prompt argument or template variable (completion/complete)',
    flags: ['arg', 'format'],
    check: count(3, 4, 'server target argument prefix'),
    run: ({ args, options }) => completeCommand(args[0], args[1], args[2], args[3] ?? '', options),
  },
  {
    name: 'log',
    usage: 'log <server> [level] [--format json]',
    summary: 'Set the log level and print server log messages until Ctrl-C (legacy era)',
    flags: ['format'],
    check: count(1, 2, 'server level'),
    run: ({ args, options }) => logCommand(args[0], args[1], options),
  },
  {
    name: 'ping',
    usage: 'ping <server> [--format json|<template>]',
    summary: 'Time one round trip (ping; server/discover on 2026-07-28 servers)',
    flags: ['format'],
    check: count(1, 1, 'server'),
    run: ({ args, options }) => pingCommand(args[0], options),
  },
  ...(['login', 'logout', 'status'] as const).map((action): CommandSpec => ({
    name: `auth ${action}`,
    usage: `auth ${action} <server>`,
    summary: {
      login: 'Log in to an HTTP server with OAuth',
      logout: 'Remove stored OAuth credentials',
      status: 'Show whether credentials are stored',
    }[action],
    check: count(1, 1, 'server'),
    run: ({ args, options }) => authCommand(action, args[0], options.configPath),
  })),
  {
    name: 'config',
    usage: 'config [--format json|<template>]',
    summary: 'Show where each server comes from and the files searched',
    flags: ['format'],
    check: count(0, 0, ''),
    run: ({ options }) => configCommand(options),
  },
  {
    name: 'version',
    usage: 'version',
    summary: 'Show version',
    check: count(0, 0, ''),
    run: async () => console.log(`mcp v${VERSION}`),
  },
  {
    name: 'help',
    usage: 'help [command]',
    summary: 'Show help for a command',
    run: async ({ args }) => console.log(helpText(args)),
  },
];

// ============================================================================
// Lookup
// ============================================================================

/** Every spelling (name and aliases) mapped to its command */
const SPELLINGS: Array<{ words: string[]; command: CommandSpec }> = COMMANDS.flatMap((command) =>
  [command.name, ...(command.aliases ?? [])].map((spelling) => ({
    words: spelling.split(' '),
    command,
  }))
).toSorted((a, b) => b.words.length - a.words.length);

/** Management commands: first words of multi-word commands (server, tool, skill, ...) */
export const GROUPS: string[] = [
  ...new Set(
    COMMANDS.flatMap((command) => [command.name, ...(command.aliases ?? [])])
      .filter((spelling) => spelling.includes(' '))
      .map((spelling) => spelling.split(' ')[0])
  ),
];

function topLevelWords(): string[] {
  return [...new Set(SPELLINGS.map((s) => s.words[0]))];
}

function groupVerbs(group: string): string[] {
  return [
    ...new Set(
      SPELLINGS.filter((s) => s.words.length > 1 && s.words[0] === group).map((s) => s.words[1])
    ),
  ];
}

/** Find the command spelled by the leading words; returns it and how many words it used */
export function matchCommand(words: string[]): { command: CommandSpec; used: number } | undefined {
  for (const spelling of SPELLINGS) {
    if (spelling.words.every((word, i) => words[i] === word)) {
      return { command: spelling.command, used: spelling.words.length };
    }
  }
  return undefined;
}

// ============================================================================
// Help
// ============================================================================

function flagLine(key: FlagKey): string {
  const spec = FLAGS[key];
  const names = spec.names.join(', ') + (spec.value ? ` <${spec.value}>` : '');
  return `  ${names.padEnd(26)} ${spec.summary}`;
}

function commandLines(commands: CommandSpec[], strip = ''): string[] {
  return commands.map((command) => {
    const name = command.name.slice(strip.length);
    const aliases = command.aliases?.length ? ` (alias: ${command.aliases.join(', ')})` : '';
    return `  ${name.padEnd(16)} ${command.summary}${aliases}`;
  });
}

function commandHelp(command: CommandSpec): string {
  const lines = [`Usage:  mcp ${command.usage}`, '', command.summary];
  if (command.aliases?.length)
    lines.push('', `Aliases: ${command.aliases.map((a) => `mcp ${a}`).join(', ')}`);
  const flags = [...(command.flags ?? []), ...GLOBAL_FLAGS];
  lines.push('', 'Options:', ...flags.map(flagLine));
  return lines.join('\n');
}

function groupHelp(group: string): string {
  const commands = COMMANDS.filter((command) => command.name.startsWith(`${group} `));
  return [
    `Usage:  mcp ${group} COMMAND`,
    '',
    'Commands:',
    ...commandLines(commands, `${group} `),
    '',
    `Run 'mcp ${group} COMMAND --help' for more information on a command.`,
  ].join('\n');
}

function mainHelp(): string {
  const visible = COMMANDS.filter((command) => !command.hidden);
  const topLevel = visible.filter((command) => !command.name.includes(' '));
  return [
    `mcp v${VERSION} - a docker-style CLI for MCP servers`,
    '',
    'Usage:  mcp [OPTIONS] COMMAND',
    '',
    'Servers come from Claude Code (~/.claude.json, .mcp.json) and mcp_servers.json;',
    "-c/--config uses one file instead. 'mcp config' shows where each server comes from.",
    '',
    'Commands:',
    ...commandLines(topLevel),
    '',
    'Management Commands:',
    ...GROUPS.map((group) => {
      const verbs = COMMANDS.filter((c) => c.name.startsWith(`${group} `)).map(
        (c) => c.name.split(' ')[1]
      );
      return `  ${group.padEnd(16)} ${verbs.join(', ')}`;
    }),
    '',
    'Global Options:',
    ...GLOBAL_FLAGS.map(flagLine),
    '',
    'Examples:',
    '  mcp ls                                     # servers, with scope and status',
    "  mcp tool ls context7                       # a server's tools",
    "  mcp grep '*file*'                          # find tools by name",
    '  mcp inspect filesystem/read_file           # input schema as JSON',
    `  mcp call filesystem read_file '{"path":"./README.md"}'`,
    '  mcp call filesystem/read_file --arg path=./README.md',
    '  echo \'{"path":"./README.md"}\' | mcp call filesystem read_file',
    '  mcp resource ls draw                       # resources, every page',
    '  mcp resource cat draw skill://draw/SKILL.md',
    '  mcp prompt get srv review lang=ts          # prompt messages as text',
    '  mcp complete srv review lang t             # completion/complete',
    '  mcp ping draw                              # one timed round trip',
    '',
    'Environment:',
    '  MCP_CONFIG_PATH        Same as -c/--config',
    '  MCP_NO_CLAUDE=1        Skip Claude Code config discovery',
    '  CLAUDE_CONFIG_DIR      Claude Code config dir (reads $CLAUDE_CONFIG_DIR/.claude.json)',
    '  MCP_CLAUDE_CONFIG      Path to the claude.json file to read',
    '  MCP_NO_DAEMON=1        Disable connection caching',
    '  MCP_PROTOCOL           legacy (default), auto, or a revision such as 2026-07-28',
    '  MCP_DEBUG=1            Debug logging (same as -d)',
    '',
    "Run 'mcp COMMAND --help' for more information on a command.",
  ].join('\n');
}

/** Help for `mcp help [words...]` */
export function helpText(words: string[] = []): string {
  if (words.length === 0) return mainHelp();
  const match = matchCommand(words);
  if (match) return commandHelp(match.command);
  if (GROUPS.includes(words[0])) return groupHelp(words[0]);
  return mainHelp();
}

// ============================================================================
// Parse
// ============================================================================

export type ParseResult =
  | { kind: 'run'; invocation: Invocation }
  | { kind: 'help'; text: string }
  | { kind: 'error'; error: CliError };

/**
 * Split bundled short flags (`-aq` → `-a -q`, `-ac file` → `-a -c file`) when every
 * letter is a known flag and only the last takes a value; anything else is left for the parser to judge. Stops at `--`.
 */
export function expandShortFlags(argv: string[]): string[] {
  const end = argv.indexOf('--');
  return argv.flatMap((arg, i) => {
    if ((end !== -1 && i > end) || !/^-[a-zA-Z]{2,}$/.test(arg)) return [arg];
    const flags = Array.from(arg.slice(1), (letter) => `-${letter}`);
    // Only the last flag may take a value (`-ac path`), as in getopt
    const bundled = flags.every((flag, index) => {
      const key = FLAG_BY_NAME.get(flag);
      return key !== undefined && (!FLAGS[key].value || index === flags.length - 1);
    });
    return bundled ? flags : [arg];
  });
}

function emptyFlags(): ParsedFlags {
  return {
    debug: false,
    quiet: false,
    all: false,
    noTrunc: false,
    arg: [],
    showSecrets: false,
    help: false,
    version: false,
  };
}

/**
 * Parse argv (without `bun`/script) into a command invocation, help text, or an error.
 * Flags may appear anywhere; `--` ends flag parsing; a lone `-` is a positional (stdin).
 */
export function parseCli(input: string[]): ParseResult {
  const argv = expandShortFlags(input);
  const flags = emptyFlags();
  const seen: Array<{ key: FlagKey; raw: string }> = [];
  const positionals: string[] = [];

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--') {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (!arg.startsWith('-') || arg === '-') {
      positionals.push(arg);
      continue;
    }

    const eq = arg.startsWith('--') ? arg.indexOf('=') : -1;
    const name = eq === -1 ? arg : arg.slice(0, eq);
    const key = FLAG_BY_NAME.get(name);
    if (!key) {
      const command = matchCommand(positionals)?.command.name;
      return { kind: 'error', error: unknownOptionError(arg, command) };
    }
    seen.push({ key, raw: name });

    const spec = FLAGS[key];
    if (spec.value) {
      const value = eq === -1 ? argv[++i] : arg.slice(eq + 1);
      if (value === undefined) {
        return { kind: 'error', error: missingArgumentError(name, spec.value) };
      }
      if (key === 'arg') flags.arg.push(value);
      else if (key === 'config') flags.config = value;
      else if (key === 'format') flags.format = value;
      else if (key === 'output') flags.output = value;
      else if (key === 'count') flags.count = value;
      else if (key === 'timeout') flags.timeout = value;
    } else {
      (flags as unknown as Record<string, boolean>)[key] = true;
    }
  }

  if (flags.format === '') {
    return {
      kind: 'error',
      error: invalidOptionValueError('--format', '', "'table', 'json' or a template"),
    };
  }

  for (const [key, flag] of [
    ['count', '--count'],
    ['timeout', '--timeout'],
  ] as const) {
    const value = flags[key];
    if (value !== undefined && !/^[1-9][0-9]*$/.test(value)) {
      return { kind: 'error', error: invalidOptionValueError(flag, value, 'a positive integer') };
    }
  }

  const match = matchCommand(positionals);

  // -v/--version prints the version wherever it appears (like docker), never runs a command
  if (flags.version && !flags.help) {
    return run(COMMANDS.find((c) => c.name === 'version') as CommandSpec, [], flags);
  }

  if (!match) {
    if (positionals.length === 0) return { kind: 'help', text: mainHelp() };

    const [first, second] = positionals;
    if (GROUPS.includes(first)) {
      if (second === undefined || flags.help) return { kind: 'help', text: groupHelp(first) };
      return { kind: 'error', error: unknownSubcommandError(second, groupVerbs(first), first) };
    }
    if (flags.help) return { kind: 'help', text: mainHelp() };

    // `mcp server tool` or `mcp server/tool`: a tool reference without a command
    if (first.includes('/')) {
      const { server, tool } = parseTarget(first);
      return {
        kind: 'error',
        error: ambiguousCommandError(server, tool ?? '', positionals.length > 1),
      };
    }
    if (
      second !== undefined &&
      /^[a-zA-Z_][a-zA-Z0-9_-]*$/.test(second) &&
      !topLevelWords().includes(first)
    ) {
      const error = unknownSubcommandError(first, topLevelWords());
      if (!error.suggestion?.startsWith('Did you mean')) {
        return {
          kind: 'error',
          error: ambiguousCommandError(first, second, positionals.length > 2),
        };
      }
      return { kind: 'error', error };
    }
    return { kind: 'error', error: unknownSubcommandError(first, topLevelWords()) };
  }

  const { command, used } = match;
  if (flags.help) return { kind: 'help', text: commandHelp(command) };

  const allowed = new Set([...GLOBAL_FLAGS, ...(command.flags ?? [])]);
  const rejected = seen.find(({ key }) => !allowed.has(key));
  if (rejected) return { kind: 'error', error: unknownOptionError(rejected.raw, command.name) };

  return run(command, positionals.slice(used), flags);
}

function run(command: CommandSpec, args: string[], flags: ParsedFlags): ParseResult {
  const error = command.check?.(args, command);
  if (error) return { kind: 'error', error };
  return {
    kind: 'run',
    invocation: {
      command,
      args,
      flags,
      options: {
        configPath: flags.config,
        format: flags.format,
        quiet: flags.quiet,
        all: flags.all,
        noTrunc: flags.noTrunc,
        showSecrets: flags.showSecrets,
        argPairs: flags.arg,
        output: flags.output,
        ...(flags.count !== undefined && { count: Number(flags.count) }),
        ...(flags.timeout !== undefined && { timeoutMs: Number(flags.timeout) }),
      },
    },
  };
}

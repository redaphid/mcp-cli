/**
 * Parser tests for the docker-style command surface
 */

import { describe, expect, test } from 'bun:test';

import { COMMANDS, GROUPS, type ParseResult, helpText, parseCli } from '../src/cli';

function ok(argv: string[]) {
  const result = parseCli(argv);
  if (result.kind !== 'run') throw new Error(`expected run, got ${JSON.stringify(result)}`);
  return result.invocation;
}

function error(argv: string[]) {
  const result = parseCli(argv);
  if (result.kind !== 'error') throw new Error(`expected error, got ${result.kind}`);
  return result.error;
}

function help(argv: string[]): string {
  const result: ParseResult = parseCli(argv);
  if (result.kind !== 'help') throw new Error(`expected help, got ${result.kind}`);
  return result.text;
}

describe('parseCli', () => {
  test('no arguments prints help', () => {
    expect(help([])).toContain('Usage:  mcp [OPTIONS] COMMAND');
  });

  test.each([
    [['ls'], 'ls'],
    [['server', 'ls'], 'ls'],
    [['server', 'list'], 'ls'],
    [['servers'], 'ls'],
    [['tool', 'ls'], 'tool ls'],
    [['tools'], 'tool ls'],
    [['tool', 'inspect', 'a/b'], 'tool inspect'],
    [['server', 'inspect', 'a'], 'server inspect'],
    [['inspect', 'a'], 'inspect'],
    [['call', 'a', 'b'], 'call'],
    [['run', 'a/b'], 'call'],
    [['grep', '*x*'], 'grep'],
    [['search', '*x*'], 'grep'],
    [['skill', 'ls'], 'skill ls'],
    [['skill', 'cat', 's', 'name'], 'skill cat'],
    [['resource', 'cat', 's', 'uri://x'], 'resource cat'],
    [['resource', 'ls', 's'], 'resource ls'],
    [['resources', 's'], 'resource ls'],
    [['resource', 'list', 's'], 'resource ls'],
    [['resource', 'template', 'ls', 's'], 'resource template ls'],
    [['resource', 'templates', 's'], 'resource template ls'],
    [['resource', 'watch', 's', 'a://1', 'a://2'], 'resource watch'],
    [['prompt', 'ls', 's'], 'prompt ls'],
    [['prompts', 's'], 'prompt ls'],
    [['prompt', 'get', 's', 'p', 'k=v'], 'prompt get'],
    [['prompt', 'get', 's/p'], 'prompt get'],
    [['complete', 's', 'p', 'arg'], 'complete'],
    [['complete', 's', 'note://{x}', 'x', 'pre'], 'complete'],
    [['log', 's'], 'log'],
    [['log', 's', 'debug'], 'log'],
    [['ping', 's'], 'ping'],
    [['auth', 'login', 's'], 'auth login'],
    [['auth', 'status', 's'], 'auth status'],
    [['config'], 'config'],
    [['version'], 'version'],
    [['help', 'tool', 'ls'], 'help'],
  ])('%p runs %s', (argv, name) => {
    expect(ok(argv).command.name).toBe(name);
  });

  test('-v and --version run version', () => {
    expect(ok(['-v']).command.name).toBe('version');
    expect(ok(['--version']).command.name).toBe('version');
  });

  test('global flags are accepted anywhere', () => {
    const before = ok(['-c', 'x.json', '-d', 'ls']);
    const after = ok(['ls', '--config', 'x.json', '--debug']);
    for (const inv of [before, after]) {
      expect(inv.options.configPath).toBe('x.json');
      expect(inv.flags.debug).toBe(true);
    }
    expect(ok(['--config=y.json', 'config']).options.configPath).toBe('y.json');
  });

  test('ls flags: -a, -q, --format', () => {
    const inv = ok(['ls', '-a', '-q', '--format', 'json']);
    expect(inv.options).toMatchObject({ all: true, quiet: true, format: 'json' });
    expect(ok(['ls', '--format={{.name}}']).options.format).toBe('{{.name}}');
  });

  test('tool ls takes server names and --no-trunc', () => {
    const inv = ok(['tool', 'ls', 'a', 'b', '--no-trunc']);
    expect(inv.args).toEqual(['a', 'b']);
    expect(inv.options.noTrunc).toBe(true);
  });

  test('call keeps JSON, stdin dash and --arg pairs', () => {
    const inline = ok(['call', 'srv', 'tool', '{"a":1}']);
    expect(inline.args).toEqual(['srv', 'tool', '{"a":1}']);

    const slash = ok(['call', 'srv/tool', '-']);
    expect(slash.args).toEqual(['srv/tool', '-']);

    const pairs = ok(['call', 'srv/tool', '--arg', 'a=1', '--arg=b=two']);
    expect(pairs.options.argPairs).toEqual(['a=1', 'b=two']);
  });

  test('-- ends flag parsing', () => {
    expect(ok(['call', 'srv', 'tool', '--', '--literal']).args).toEqual([
      'srv',
      'tool',
      '--literal',
    ]);
  });

  test('flags a command does not take are rejected', () => {
    const err = error(['call', 's', 't', '-a']);
    expect(err.type).toBe('UNKNOWN_OPTION');
    expect(err.message).toContain('call');
    expect(error(['ls', '--arg', 'x=1']).type).toBe('UNKNOWN_OPTION');
  });

  test('unknown options get context-aware suggestions', () => {
    expect(error(['inspect', '--server', 'fs']).suggestion).toContain('positional');
    expect(error(['call', 's', 't', '--args', '{}']).suggestion).toContain('--arg key=value');
  });

  test('missing and extra arguments', () => {
    expect(error(['call']).type).toBe('MISSING_ARGUMENT');
    expect(error(['call', 'server']).message).toContain('tool');
    expect(error(['call', 'server/']).type).toBe('MISSING_ARGUMENT');
    expect(error(['grep']).message).toContain('pattern');
    expect(error(['grep', 'a', 'b']).type).toBe('TOO_MANY_ARGUMENTS');
    expect(error(['inspect']).type).toBe('MISSING_ARGUMENT');
    expect(error(['inspect', 'a/b', 'c']).type).toBe('TOO_MANY_ARGUMENTS');
    expect(error(['server', 'inspect', 'a/b']).type).toBe('MISSING_ARGUMENT');
    expect(error(['auth', 'login']).type).toBe('MISSING_ARGUMENT');
    expect(error(['resource', 'cat', 'srv']).message).toContain('uri');
    expect(error(['-c']).type).toBe('MISSING_ARGUMENT');
  });

  test('unknown commands suggest the closest one', () => {
    expect(error(['inspct', 'x']).suggestion).toContain("'mcp inspect'");
    expect(error(['exec', 'srv', 'tool']).suggestion).toContain("'mcp call'");
    expect(error(['info', 'srv']).suggestion).toContain("'mcp inspect'");
    expect(error(['list']).suggestion).toContain("'mcp ls'");
    expect(error(['skills']).suggestion).toContain("'mcp skill ls'");
    expect(error(['read', 'srv', 'uri']).suggestion).toContain("'mcp resource cat'");
    expect(error(['tool', 'lst']).suggestion).toContain("'mcp tool ls'");
  });

  test('typos of familiar words reach the right command', () => {
    expect(error(['infoo']).suggestion).toBe("Did you mean 'mcp inspect'?");
    const withServer = error(['infoo', 'context7']);
    expect(withServer.type).toBe('UNKNOWN_SUBCOMMAND');
    expect(withServer.suggestion).toBe("Did you mean 'mcp inspect'?");
    expect(error(['lsit']).suggestion).toBe("Did you mean 'mcp ls'?");
  });

  test('bundled short flags', () => {
    expect(ok(['ls', '-aq']).options).toMatchObject({ all: true, quiet: true });
    expect(ok(['-dq', 'tool', 'ls']).flags).toMatchObject({ debug: true, quiet: true });
    // A value flag may end a bundle, as in getopt; anywhere else it cannot
    expect(ok(['ls', '-ac', 'x.json']).flags).toMatchObject({ all: true, config: 'x.json' });
    expect(error(['ls', '-ca', 'x.json']).type).toBe('UNKNOWN_OPTION');
    expect(error(['ls', '-ax']).type).toBe('UNKNOWN_OPTION');
  });

  test('-v prints the version instead of running the command', () => {
    expect(ok(['ls', '-v']).command.name).toBe('version');
    expect(ok(['call', 'a', 'b', '--version']).command.name).toBe('version');
  });

  test('a bare tool reference is ambiguous, not unknown', () => {
    expect(error(['srv/tool']).type).toBe('AMBIGUOUS_COMMAND');
    expect(error(['someserver', 'sometool']).type).toBe('AMBIGUOUS_COMMAND');
    expect(error(['someserver', 'sometool', '{}']).suggestion).toContain("'<json>'");
  });

  test('help for commands and management commands', () => {
    expect(help(['tool', 'ls', '--help'])).toContain('Usage:  mcp tool ls');
    expect(help(['call', '-h'])).toContain('--arg <key=value>');
    expect(help(['tool'])).toContain('Usage:  mcp tool COMMAND');
    expect(help(['skill', '--help'])).toContain('cat');
    expect(helpText(['inspect'])).toContain('Usage:  mcp inspect');
  });

  test('primitive commands take their flags and arguments', () => {
    expect([
      ok(['resource', 'cat', 's', 'x://y', '-o', 'out.png']).options.output,
      ok(['prompt', 'get', 's', 'p', '--arg', 'k=v']).options.argPairs,
      ok(['complete', 's', 'p', 'a', '', '--arg', 'k=v']).args,
      ok(['resource', 'ls', 's', '-q']).options.quiet,
    ]).toEqual(['out.png', ['k=v'], ['s', 'p', 'a', ''], true]);
  });

  test('primitive commands check their argument counts', () => {
    expect([
      error(['resource', 'ls']).type,
      error(['resource', 'ls', 'a', 'b']).type,
      error(['resource', 'watch', 's']).type,
      error(['prompt', 'get', 's']).type,
      error(['complete', 's', 'p']).type,
      error(['complete', 's', 'p', 'a', 'b', 'c']).type,
      error(['log', 's', 'info', 'x']).type,
      error(['ping']).type,
      error(['ping', 's', '-o', 'x']).type,
    ]).toEqual([
      'MISSING_ARGUMENT',
      'TOO_MANY_ARGUMENTS',
      'MISSING_ARGUMENT',
      'MISSING_ARGUMENT',
      'MISSING_ARGUMENT',
      'TOO_MANY_ARGUMENTS',
      'TOO_MANY_ARGUMENTS',
      'MISSING_ARGUMENT',
      'UNKNOWN_OPTION',
    ]);
  });

  test('resources and prompts are commands now, not an ambiguous tool call', () => {
    expect(help(['resource'])).toContain('template ls');
  });

  test('every command has usage and summary; groups are derived', () => {
    for (const command of COMMANDS) {
      expect(command.usage.startsWith(command.name.split(' ')[0])).toBe(true);
      expect(command.summary.length).toBeGreaterThan(0);
    }
    expect(GROUPS).toEqual(['server', 'tool', 'skill', 'resource', 'prompt', 'auth']);
  });
});

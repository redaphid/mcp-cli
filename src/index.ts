#!/usr/bin/env -S bun --no-env-file --config=/dev/null --tsconfig-override=/dev/null
/**
 * mcp - a docker-style CLI for MCP servers
 *
 * Commands live in the table in ./cli.ts; run `mcp --help` for the surface.
 */

import { parseCli } from './cli.js';
import { runDaemonFromArgs } from './daemon.js';
import { ErrorCode, formatCliError, invalidProtocolError } from './errors.js';
import { protocolMode } from './primitives.js';

async function main(): Promise<void> {
  const parsed = parseCli(process.argv.slice(2));

  if (parsed.kind === 'help') {
    console.log(parsed.text);
    return;
  }
  if (parsed.kind === 'error') {
    console.error(formatCliError(parsed.error));
    process.exit(parsed.error.code);
  }

  try {
    protocolMode();
  } catch (error) {
    console.error(formatCliError(invalidProtocolError((error as Error).message)));
    process.exit(ErrorCode.CLIENT_ERROR);
  }

  const { invocation } = parsed;
  if (invocation.flags.debug) process.env.MCP_DEBUG = '1';
  await invocation.command.run(invocation);
}

if (process.argv[2] === '--daemon') {
  // Compiled binaries re-execute themselves as the daemon (see spawnDaemon)
  runDaemonFromArgs(process.argv.slice(3)).catch((error) => {
    console.error('Daemon failed:', error);
    process.exit(1);
  });
} else {
  // Handle graceful shutdown on SIGINT/SIGTERM
  process.on('SIGINT', () => {
    process.exit(130); // 128 + SIGINT(2)
  });
  process.on('SIGTERM', () => {
    process.exit(143); // 128 + SIGTERM(15)
  });

  main()
    .then(() => {
      // Use setImmediate to let stdout flush before exiting
      setImmediate(() => process.exit(process.exitCode ?? 0));
    })
    .catch((error) => {
      // Error message already formatted by command handlers
      console.error(error.message);
      const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
      setImmediate(() => process.exit(typeof code === 'number' ? code : ErrorCode.CLIENT_ERROR));
    });
}

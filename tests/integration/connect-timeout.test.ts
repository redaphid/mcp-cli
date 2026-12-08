/**
 * Connecting to a server that accepts the socket and never answers must fail within the
 * connect timeout, not MCP_TIMEOUT (30 min). The 30s default is a unit test of
 * getConnectTimeoutMs (tests/shared.test.ts); here MCP_CONNECT_TIMEOUT=2 keeps it fast.
 */

import { afterAll, beforeAll, expect, test } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { $ } from 'bun';

const cli = join(import.meta.dir, '..', '..', 'src', 'index.ts');

let dir: string;
let blackHole: Bun.TCPSocketListener<undefined>;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'mcp-cli-connect-'));
  // Accepts connections and reads requests, but never replies
  blackHole = Bun.listen({ hostname: '127.0.0.1', port: 0, socket: { data() {} } });
  await writeFile(
    join(dir, 'mcp_servers.json'),
    JSON.stringify({ mcpServers: { silent: { url: `http://127.0.0.1:${blackHole.port}/mcp` } } })
  );
});

afterAll(async () => {
  blackHole.stop(true);
  await rm(dir, { recursive: true, force: true });
});

test('a silent HTTP server fails after the connect timeout', async () => {
  const env: Record<string, string | undefined> = { ...process.env, MCP_NO_DAEMON: '1' };
  for (const key of ['MCP_TIMEOUT', 'MCP_MAX_RETRIES']) delete env[key];
  env.MCP_CONNECT_TIMEOUT = '2';

  const started = Date.now();
  const result = await $`bun run ${cli} -c ${join(dir, 'mcp_servers.json')} ls`
    .env(env)
    .nothrow()
    .quiet();
  const elapsed = Date.now() - started;

  expect(result.stdout.toString()).toMatch(
    /silent\s+file\s+http\s+-\s+error: Connection timed out after 2s/
  );
  expect(elapsed).toBeGreaterThan(1_900);
  expect(elapsed).toBeLessThan(20_000);
}, 30_000);

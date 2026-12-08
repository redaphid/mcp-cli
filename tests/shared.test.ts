/**
 * Command helpers: error descriptions, connect deadline, sorted suggestions
 */

import { afterEach, describe, expect, test } from 'bun:test';

import { withDeadline } from '../src/client';
import { describeError } from '../src/commands/shared';
import { getConnectTimeoutMs } from '../src/config';
import { serverNotFoundError } from '../src/errors';

describe('describeError', () => {
  test('adds the HTTP status the SDK left out of the message', () => {
    const error = Object.assign(new Error('Error POSTing to endpoint: '), {
      data: { status: 404, statusText: 'Not Found', text: '' },
    });
    expect(describeError(error)).toBe('Error POSTing to endpoint (HTTP 404 Not Found)');
  });

  test('leaves messages that already name the status', () => {
    const error = Object.assign(new Error('Error POSTing to endpoint (HTTP 401): nope'), {
      data: { status: 401 },
    });
    expect(describeError(error)).toBe('Error POSTing to endpoint (HTTP 401): nope');
    expect(describeError(new Error('plain'))).toBe('plain');
  });
});

describe('getConnectTimeoutMs', () => {
  const saved = { timeout: process.env.MCP_TIMEOUT, connect: process.env.MCP_CONNECT_TIMEOUT };
  afterEach(() => {
    for (const [key, value] of [
      ['MCP_TIMEOUT', saved.timeout],
      ['MCP_CONNECT_TIMEOUT', saved.connect],
    ] as const) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  test('HTTP defaults to 30s, not the 30 min call timeout', () => {
    delete process.env.MCP_TIMEOUT;
    delete process.env.MCP_CONNECT_TIMEOUT;
    expect(getConnectTimeoutMs('http')).toBe(30_000);
    expect(getConnectTimeoutMs('stdio')).toBe(1_800_000);
  });

  test('MCP_CONNECT_TIMEOUT sets both, capped by MCP_TIMEOUT', () => {
    process.env.MCP_CONNECT_TIMEOUT = '90';
    expect(getConnectTimeoutMs('stdio')).toBe(90_000);
    process.env.MCP_TIMEOUT = '5';
    expect(getConnectTimeoutMs('http')).toBe(5_000);
  });
});

describe('withDeadline', () => {
  test('rejects a connect that never settles, after cleaning up', async () => {
    let cleaned = false;
    const never = new Promise<void>(() => {});
    await expect(
      withDeadline(never, 50, () => {
        cleaned = true;
      })
    ).rejects.toThrow('Connection timed out');
    expect(cleaned).toBe(true);
  });

  test('passes through a result in time', async () => {
    expect(await withDeadline(Promise.resolve(7), 1000, () => {})).toBe(7);
  });
});

test('serverNotFoundError lists servers sorted', () => {
  expect(serverNotFoundError('x', ['soul', 'context7', 'deepwiki']).details).toBe(
    'Available servers: context7, deepwiki, soul'
  );
});

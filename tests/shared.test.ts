/**
 * Command helpers: error descriptions, connect deadline, sorted suggestions
 */

import { describe, expect, test } from 'bun:test';

import { withDeadline } from '../src/client';
import { describeError } from '../src/commands/shared';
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

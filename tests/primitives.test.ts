/**
 * Pure parts of the docker-style primitive commands: pagination, capability gates,
 * completion references, prompt arguments, prompt rendering and log levels.
 */

import { describe, expect, test } from 'bun:test';

import {
  LOG_LEVELS,
  completionRef,
  hasCapability,
  parsePromptArgs,
  renderPromptMessages,
  walkPages,
} from '../src/primitives';

describe('walkPages', () => {
  test('follows nextCursor until a page has none', async () => {
    const cursors: Array<string | undefined> = [];
    const pages: Record<string, { items: number[]; nextCursor?: string }> = {
      start: { items: [1, 2], nextCursor: 'a' },
      a: { items: [3, 4], nextCursor: 'b' },
      b: { items: [5] },
    };
    const listing = await walkPages(async (cursor) => {
      cursors.push(cursor);
      return pages[cursor ?? 'start'];
    });
    expect({ listing, cursors }).toEqual({
      listing: { items: [1, 2, 3, 4, 5], pages: 3 },
      cursors: [undefined, 'a', 'b'],
    });
  });

  test('treats an empty-string cursor as a cursor, not the end', async () => {
    const listing = await walkPages(async (cursor) =>
      cursor === undefined ? { items: ['x'], nextCursor: '' } : { items: ['y'] }
    );
    expect(listing.items).toEqual(['x', 'y']);
  });

  test('stops with an error when a server repeats a cursor', async () => {
    const result = walkPages(async () => ({ items: [1], nextCursor: 'same' }));
    expect(result).rejects.toThrow("repeated cursor 'same'");
  });

  test('stops with an error past the page cap', async () => {
    let n = 0;
    const result = walkPages(async () => ({ items: [n], nextCursor: `c${n++}` }), 3);
    expect(result).rejects.toThrow('more than 3 pages');
  });
});

describe('hasCapability', () => {
  const caps = { resources: { subscribe: true }, prompts: {}, logging: {} };

  test('a present object capability counts, even when empty', () => {
    expect(hasCapability(caps, 'prompts')).toBe(true);
  });

  test('a nested flag counts only when true', () => {
    expect([
      hasCapability(caps, 'resources.subscribe'),
      hasCapability({ resources: { subscribe: false } }, 'resources.subscribe'),
      hasCapability({ resources: {} }, 'resources.subscribe'),
    ]).toEqual([true, false, false]);
  });

  test('a missing capability does not count', () => {
    expect([hasCapability(caps, 'completions'), hasCapability(undefined, 'prompts')]).toEqual([
      false,
      false,
    ]);
  });
});

describe('completionRef', () => {
  test('a bare name is a prompt', () => {
    expect(completionRef('review')).toEqual({ type: 'ref/prompt', name: 'review' });
  });

  test('a URI or URI template is a resource template', () => {
    expect([completionRef('note://{name}'), completionRef('file:///x')]).toEqual([
      { type: 'ref/resource', uri: 'note://{name}' },
      { type: 'ref/resource', uri: 'file:///x' },
    ]);
  });

  test('a template without a scheme but with a variable is a resource template', () => {
    expect(completionRef('{owner}/{repo}')).toEqual({
      type: 'ref/resource',
      uri: '{owner}/{repo}',
    });
  });
});

describe('parsePromptArgs', () => {
  test('key=value words become string arguments; values keep later equals signs', () => {
    expect(parsePromptArgs(['lang=ts', 'q=a=b'], [])).toEqual({ lang: 'ts', q: 'a=b' });
  });

  test('a JSON object is read as the arguments, and --arg pairs override it', () => {
    expect(parsePromptArgs(['{"lang":"ts","style":"x"}'], ['style=strict'])).toEqual({
      lang: 'ts',
      style: 'strict',
    });
  });

  test('--arg values stay strings even when they parse as JSON', () => {
    expect(parsePromptArgs([], ['n=5', 'flag=true'])).toEqual({ n: '5', flag: 'true' });
  });

  test('a JSON value that is not a string is refused: prompt arguments are strings', () => {
    expect(() => parsePromptArgs(['{"n":5}'], [])).toThrow("argument 'n' must be a string");
  });

  test('a word that is neither key=value nor a JSON object is refused', () => {
    expect(() => parsePromptArgs(['ts'], [])).toThrow("expected key=value, got 'ts'");
  });
});

describe('renderPromptMessages', () => {
  test('text messages print as [role] text, in order', () => {
    expect(
      renderPromptMessages([
        { role: 'user', content: { type: 'text', text: 'Review this' } },
        { role: 'assistant', content: { type: 'text', text: 'Send it.' } },
      ])
    ).toBe('[user] Review this\n[assistant] Send it.');
  });

  test('binary and embedded content print as a placeholder, never as base64', () => {
    expect(
      renderPromptMessages([
        { role: 'user', content: { type: 'image', mimeType: 'image/png', data: 'iVBORw==' } },
        { role: 'user', content: { type: 'audio', mimeType: 'audio/wav', data: 'AAAA' } },
        {
          role: 'user',
          content: { type: 'resource', resource: { uri: 'note://one', text: 'hi' } },
        },
        { role: 'user', content: { type: 'resource_link', uri: 'note://two', name: 'two' } },
      ])
    ).toBe(
      [
        '[user] [image image/png, 4 bytes]',
        '[user] [audio audio/wav, 3 bytes]',
        '[user] [resource note://one]\nhi',
        '[user] [resource_link note://two]',
      ].join('\n')
    );
  });
});

describe('LOG_LEVELS', () => {
  test('are the eight RFC 5424 severities, least severe first', () => {
    expect(LOG_LEVELS).toEqual([
      'debug',
      'info',
      'notice',
      'warning',
      'error',
      'critical',
      'alert',
      'emergency',
    ]);
  });
});

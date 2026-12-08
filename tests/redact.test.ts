/**
 * Secret redaction for printed configs
 */

import { describe, expect, test } from 'bun:test';

import { redactArgs, redactConfig, redactUrl } from '../src/redact';

describe('redact', () => {
  test('header and env values', () => {
    expect(redactConfig({ url: 'https://x/mcp', headers: { Authorization: 'Bearer t' } })).toEqual({
      url: 'https://x/mcp',
      headers: { Authorization: '<redacted>' },
    });
    expect(redactConfig({ command: 'srv', env: { TOKEN: 't' } })).toEqual({
      command: 'srv',
      env: { TOKEN: '<redacted>' },
    });
  });

  test('URL query values and userinfo', () => {
    expect(redactUrl('https://user:pw@host/mcp?api_key=abc&mode=x')).toBe(
      'https://REDACTED:REDACTED@host/mcp?api_key=REDACTED&mode=REDACTED'
    );
    expect(redactUrl('https://host/mcp')).toBe('https://host/mcp');
    expect(redactUrl('not a url')).toBe('not a url');
    expect(redactConfig({ url: 'https://host/mcp?token=abc' })).toEqual({
      url: 'https://host/mcp?token=REDACTED',
    });
  });

  test('values of secret-looking flags in args', () => {
    expect(
      redactArgs([
        '-y',
        'server',
        '--api-key',
        'k1',
        '--token=t1',
        '--password',
        'p1',
        '--client-secret',
        's1',
        '--port',
        '8080',
        'https://u:p@h/x?key=v',
      ])
    ).toEqual([
      '-y',
      'server',
      '--api-key',
      '<redacted>',
      '--token=<redacted>',
      '--password',
      '<redacted>',
      '--client-secret',
      '<redacted>',
      '--port',
      '8080',
      'https://REDACTED:REDACTED@h/x?key=REDACTED',
    ]);
  });

  test('--show-secrets keeps everything', () => {
    const server = { command: 'srv', args: ['--token', 't'], env: { A: 'b' } };
    expect(redactConfig(server, true)).toBe(server);
  });
});

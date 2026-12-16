/**
 * Unit tests for output formatting
 */

import { describe, test, expect } from 'bun:test';

import {
  applyTemplate,
  formatObject,
  formatRows,
  formatTable,
  formatToolResult,
  formatJson,
  formatError,
} from '../src/output';

// Disable colors for testing
process.env.NO_COLOR = '1';

describe('output', () => {
  describe('formatTable', () => {
    const columns = [
      { header: 'NAME', value: (row: { name: string; desc: string }) => row.name },
      {
        header: 'DESCRIPTION',
        value: (row: { name: string; desc: string }) => row.desc,
        truncate: 8,
      },
    ];
    const rows = [
      { name: 'a', desc: 'short' },
      { name: 'longer', desc: 'a long description' },
    ];

    test('pads columns docker-style and truncates', () => {
      expect(formatTable(rows, columns).split('\n')).toEqual([
        'NAME     DESCRIPTION',
        'a        short',
        'longer   a long …',
      ]);
    });

    test('--no-trunc keeps full values', () => {
      expect(formatTable(rows, columns, true)).toContain('a long description');
    });

    test('prints only headers when empty', () => {
      expect(formatTable([], columns)).toBe('NAME   DESCRIPTION');
    });
  });

  describe('formatRows and templates', () => {
    const columns = [{ header: 'NAME', value: (row: { name: string }) => row.name }];
    const rows = [
      { name: 'x', nested: { n: 1 } },
      { name: 'y', nested: { n: 2 } },
    ];

    test('json prints the rows', () => {
      expect(JSON.parse(formatRows(rows, columns, { format: 'json' }))).toEqual(rows);
    });

    test('a template prints one line per row', () => {
      expect(formatRows(rows, columns, { format: '{{.name}}={{ .nested.n }}' })).toBe('x=1\ny=2');
    });

    test('a bare field path works like a template', () => {
      expect(applyTemplate('nested', rows[0])).toBe('{"n":1}');
      expect(applyTemplate('.name', rows[0])).toBe('x');
      expect(applyTemplate('missing.path', rows[0])).toBe('');
    });

    test('formatObject defaults to JSON', () => {
      expect(JSON.parse(formatObject({ a: 1 }))).toEqual({ a: 1 });
      expect(formatObject({ a: [1, 2] }, '{{.a.1}}')).toBe('2');
    });
  });

  describe('formatToolResult', () => {
    test('extracts text content from MCP result', () => {
      const result = {
        content: [{ type: 'text', text: 'Hello, world!' }],
      };

      const output = formatToolResult(result);
      expect(output).toBe('Hello, world!');
    });

    test('handles multiple text parts', () => {
      const result = {
        content: [
          { type: 'text', text: 'Part 1' },
          { type: 'text', text: 'Part 2' },
        ],
      };

      const output = formatToolResult(result);
      expect(output).toContain('Part 1');
      expect(output).toContain('Part 2');
    });

    test('falls back to JSON for non-text content', () => {
      const result = { data: [1, 2, 3] };
      const output = formatToolResult(result);
      expect(output).toContain('"data"');
      expect(output).toContain('1');
      expect(output).toContain('2');
      expect(output).toContain('3');
    });
  });

  describe('formatJson', () => {
    test('outputs valid JSON', () => {
      const data = { name: 'test', values: [1, 2, 3] };
      const output = formatJson(data);
      expect(JSON.parse(output)).toEqual(data);
    });
  });

  describe('formatError', () => {
    test('formats error message', () => {
      const output = formatError('Something went wrong');
      expect(output).toContain('Something went wrong');
    });
  });
});

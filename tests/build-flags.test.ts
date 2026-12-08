/**
 * Every compiled build must turn off Bun's runtime loading of the working directory's
 * `.env` and `bunfig.toml`, or any folder the binary runs in can set its environment
 * and preload code (tests/integration/untrusted-autoload.test.ts shows both).
 */

import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const repoRoot = join(import.meta.dir, '..');
const read = (path: string) => readFileSync(join(repoRoot, path), 'utf8');

const compileLines = [
  ...Object.values(JSON.parse(read('package.json')).scripts as Record<string, string>),
  ...read('.github/workflows/release.yml').split('\n'),
  ...read('install.sh').split('\n'),
].filter((line) => /bun build\b.*--compile/.test(line));

describe('compiled builds', () => {
  test('there are some', () => {
    expect(compileLines.length).toBeGreaterThan(0);
  });

  test('all turn off .env and bunfig.toml autoload', () => {
    const missing = compileLines.filter(
      (line) =>
        !line.includes('--no-compile-autoload-dotenv') ||
        !line.includes('--no-compile-autoload-bunfig')
    );

    expect(missing).toEqual([]);
  });
});

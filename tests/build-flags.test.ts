/**
 * Every compiled build must turn off Bun's runtime loading of the working directory's
 * `.env`, `bunfig.toml`, `tsconfig.json` and `package.json`, or any folder the binary runs in can set its environment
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

  test('all turn off .env, bunfig.toml, tsconfig.json and package.json autoload', () => {
    const missing = compileLines.filter(
      (line) =>
        ![
          '--no-compile-autoload-dotenv',
          '--no-compile-autoload-bunfig',
          '--no-compile-autoload-tsconfig',
          '--no-compile-autoload-package-json',
        ].every((flag) => line.includes(flag))
    );

    expect(missing).toEqual([]);
  });
});

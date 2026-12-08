# Running `mcp` in a folder you do not trust

`mcp` reads servers from the folder it runs in, and you will run it in folders you have not
trusted: a fresh clone, an unpacked archive, a synced folder. Two layers stop such a folder
from running its own code or servers:

1. **Approval** (`src/claude-config.ts`, `src/config.ts`): `.mcp.json` and `./mcp_servers.json`
   servers start only when Claude Code's settings approve them, and a folder's own
   `.claude/settings*.json` counts only for a repository you have trusted (README, "Config
   Resolution").
2. **Bun's own startup** (this page): Bun reads config files from the working directory, and
   some from its parents, before any of our code runs. A folder could use them to set our
   environment, preload its code, or swap the modules we import.

## What is supported

**The compiled binary** (`bun run build`, `dist/mcp`) is the supported way to run `mcp` in
folders you do not trust. Its code and dependencies are bundled at build time, so a folder
cannot change what it imports, and the build turns off every runtime config file Bun's
executables load (`--no-compile-autoload-dotenv`, `--no-compile-autoload-bunfig`,
`--no-compile-autoload-tsconfig`, `--no-compile-autoload-package-json`;
`tests/build-flags.test.ts` holds every compiled build to them).

**The script** (`bun install -g`, which runs `src/index.ts` through its `#!` line) closes every
input in the table below, and the tests check each one on Linux. It is still meant for
folders you trust. The table comes from Bun's docs and from trying each input, and three of
its rows (`.env`, `bunfig.toml`, `tsconfig.json`) were found one at a time by attacking the
script. A new Bun version can read a new file, the `#!` line is not tested on macOS, and on
Windows Bun starts scripts through its own shim, which may not pass the flags.

We did not make the package's `bin` the compiled binary: `bun install -g` from git runs no
build step for a package unless you list it in `trustedDependencies`, and a committed binary
is not reviewable.

## Inputs Bun takes from the working directory

Measured with Bun 1.3.5 on Linux by running `bun src/index.ts ls -a` with no flags in a folder
holding the input. "Reaches" means the folder's code ran or its server started. Every row is a
test in `tests/integration/untrusted-autoload.test.ts`, run against the binary, the script
through its `#!` line, and the stdio daemon each one starts in the folder (`src/daemon-client.ts`
starts a source-mode daemon with the same flags as the `#!` line). Every primitive command (`resource`, `prompt`,
`complete`, `ping`, and the streaming `resource watch` and `log`) runs every row the same four
ways: the binary and the script, each with and without its daemon.

| Input in the folder                                                          | Reaches `bun <file>` with no flags                                       | Closed in the script and daemon by | Closed in the binary by                                   |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------------------ | ---------------------------------- | --------------------------------------------------------- |
| `.env` setting `MCP_CONFIG_PATH`                                             | yes                                                                      | `--no-env-file`                    | `--no-compile-autoload-dotenv`                            |
| `.env` setting `CLAUDE_CONFIG_DIR` (to approve the folder's own `.mcp.json`) | yes                                                                      | `--no-env-file`                    | `--no-compile-autoload-dotenv`                            |
| `.env.local`, `.env.development`                                             | yes                                                                      | `--no-env-file`                    | `--no-compile-autoload-dotenv`                            |
| `.env` setting `NODE_PATH`                                                   | no                                                                       | `--no-env-file`                    | `--no-compile-autoload-dotenv`; imports are bundled       |
| `.env` setting `XDG_CONFIG_HOME` (a global `.bunfig.toml`)                   | no: running a file reads only the local `bunfig.toml`                    | `--no-env-file`                    | `--no-compile-autoload-dotenv`                            |
| `bunfig.toml` (`preload`, and plugins through it)                            | yes                                                                      | `--config=/dev/null`               | `--no-compile-autoload-bunfig`                            |
| `bunfig.toml` in a parent folder                                             | no                                                                       | `--config=/dev/null`               | `--no-compile-autoload-bunfig`                            |
| `tsconfig.json` `paths`                                                      | yes                                                                      | `--tsconfig-override=/dev/null`    | `--no-compile-autoload-tsconfig`; imports are bundled     |
| `tsconfig.json` `paths` in a parent folder                                   | yes                                                                      | `--tsconfig-override=/dev/null`    | as above                                                  |
| `tsconfig.json` `extends`                                                    | yes                                                                      | `--tsconfig-override=/dev/null`    | as above                                                  |
| `tsconfig.json` `baseUrl`                                                    | no                                                                       | `--tsconfig-override=/dev/null`    | as above                                                  |
| `tsconfig.json` `paths` for `node:` builtins                                 | no                                                                       | `--tsconfig-override=/dev/null`    | as above                                                  |
| `jsconfig.json` `paths`                                                      | yes                                                                      | `--tsconfig-override=/dev/null`    | as above                                                  |
| `package.json` `imports`, `exports`, a package named like our dependency     | no: they apply only to files inside that package                         | nothing needed                     | `--no-compile-autoload-package-json`; imports are bundled |
| `node_modules` holding a package named like our dependency                   | no: resolution starts at the importing file, in the package's own folder | nothing needed                     | imports are bundled                                       |

Inputs with no row, and why:

- **`NODE_OPTIONS`, `BUN_OPTIONS`, `NODE_PATH` and other variables in your own environment**:
  they are yours, like `-c`. A folder can set them only through a `.env` file, which is closed.
- **Auto-install, `bun.lock`, `.npmrc`, `package.json` `workspaces` and `overrides`**: Bun
  auto-installs only when it finds no `node_modules` above the importing file, and the
  installed package has one; the rest are read by `bun install`, which `mcp` never runs.
- **Macros**: a macro runs only when our own code imports one with `with { type: 'macro' }`,
  and `src/` has none.
- **The servers you configure**: a stdio server starts in the folder `mcp` runs in, and if its
  command is `bun ...`, that Bun reads the folder's files as above. That is your command; pass
  it the same flags.

## Commands that load the folder's files

`bun src/index.ts`, `bun run dev`, `bun run src/index.ts` and `bunx` do not pass the `#!`
line's flags, so in a folder you do not trust, its `.env`, `bunfig.toml` and `tsconfig.json`
reach `mcp`. Use them only in folders you trust.

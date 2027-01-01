# mcp

A docker-style, Bun-based CLI for [MCP (Model Context Protocol)](https://modelcontextprotocol.io/) servers. It finds the servers Claude Code uses with no config of its own.

## Features

- **Zero config with Claude Code** - Reads the same MCP servers Claude Code sees from the current directory (user, project and local scopes)
- **Docker-shaped commands** - `mcp ls`, `mcp tool ls`, `mcp inspect`, `mcp call`, with `-q`, `--format json` and templates
- **Single binary** - Compile to a standalone executable via `bun build --compile`
- **Shell-friendly** - Raw text from `call`, JSON from `inspect`, pipes with `jq`
- **Agent-optimized** - Designed for AI coding agents (Claude Code, Gemini CLI, etc.)
- **stdio and Streamable HTTP servers**, with OAuth (PKCE, loopback callbacks) for HTTP
- **Connection pooling** - Lazy-spawn daemon keeps connections warm (60s idle timeout)
- **Tool filtering** - Allow or disable specific tools per server
- **Server skills** - List and read skills a server publishes (MCP Skills extension), verified against the server's digests
- **Actionable errors** - Structured errors with the closest command and recovery suggestions

## Quick Start

### 1. Installation

**Homebrew** (macOS and Linux). This repository is its own tap, so give `brew tap` the URL:

```bash
brew tap redaphid/mcp-cli https://github.com/redaphid/mcp-cli
brew install mcp        # installs `mcp` and the `mcp-cli` alias
brew upgrade mcp        # later
```

**Prebuilt binary** (Linux and macOS, x64 and arm64; verifies the release checksum):

```bash
curl -fsSL https://raw.githubusercontent.com/redaphid/mcp-cli/main/install.sh | bash
```

**From source.** Build the single binary from source (requires [Bun](https://bun.sh/)) and put it on your `PATH`:

```bash
git clone https://github.com/redaphid/mcp-cli && cd mcp-cli
bun install
bun run build                # writes dist/mcp
cp dist/mcp ~/.local/bin/mcp
```

This is the recommended install, and the only one supported in folders you have not
trusted (a fresh clone, an unpacked archive). Bun normally reads a folder's `.env`,
`bunfig.toml` and `tsconfig.json` before any of our code runs, which would let the folder
point `mcp` at its own servers, preload its code or swap our imports. The binary bundles
its imports, and `bun run build` turns off every config file Bun's executables load at
runtime. [docs/untrusted-folders.md](docs/untrusted-folders.md) lists each input, how it
is closed, and the test that checks it.

You can also install the script with Bun, which installs `mcp` (and `mcp-cli` as an alias):

```bash
bun install -g https://github.com/redaphid/mcp-cli
```

> **Warning:** use the script in folders you trust. Its `#!` line
> (`#!/usr/bin/env -S bun --no-env-file --config=/dev/null --tsconfig-override=/dev/null`)
> closes every input in [docs/untrusted-folders.md](docs/untrusted-folders.md), and the
> tests check each one on Linux, but that list was found by trying inputs against the Bun
> we test with. A newer Bun can read a new file; macOS is not tested; on Windows Bun starts
> the script through its own shim, which may not pass the flags. `bun src/index.ts`,
> `bun run dev` and `bunx` pass none of the flags.

### 2. Find your servers

If you use Claude Code, there is nothing to configure:

```bash
mcp ls
```

```
NAME       SCOPE   TRANSPORT   TOOLS   STATUS
context7   user    http        2       ok
github     local   stdio       41      ok
docs       project http        3       auth required
```

Otherwise, create `~/.config/mcp/mcp_servers.json` (see [Configuration](#configuration)).
An `mcp_servers.json` in the current folder runs only once approved, like `.mcp.json`, or
when you name it with `-c`.

### 3. Discover tools

```bash
mcp tool ls                      # every tool on every server
mcp tool ls context7             # one server's tools
mcp grep '*file*'                # search tool names
mcp inspect filesystem/read_file # input schema as JSON
```

### 4. Call a tool

```bash
mcp call filesystem read_file '{"path": "./README.md"}'
mcp call filesystem/read_file --arg path=./README.md
echo '{"path": "./README.md"}' | mcp call filesystem read_file
```

## Usage

```
mcp [OPTIONS] COMMAND

Commands:
  ls               List servers (alias: server ls, servers)
  inspect          Show a server or a tool as JSON
  call             Call a tool (alias: run)
  grep             Search tool names by glob (alias: search)
  config           Show where each server comes from and the files searched
  version          Show version
  help             Show help for a command

Management Commands:
  server           ls, inspect
  tool             ls, inspect
  skill            ls, cat
  resource         cat
  auth             login, logout, status
```

Run `mcp COMMAND --help` for a command's usage and options.

### Options

| Option                | Commands                         | Meaning                                                       |
| --------------------- | -------------------------------- | ------------------------------------------------------------- |
| `-c, --config <path>` | all                              | Use only this config file (no Claude Code discovery)          |
| `-d, --debug`         | all                              | Debug logging to stderr (same as `MCP_DEBUG=1`)               |
| `-h, --help`          | all                              | Help                                                          |
| `-v, --version`       | all                              | Version                                                       |
| `-q, --quiet`         | `ls`, `tool ls`, `grep`          | Names only (`server` or `server/tool`)                        |
| `--format <fmt>`      | `ls`, `tool ls`, `grep`, inspect | `table` (lists), `json`, or a template such as `'{{.name}}'`  |
| `-a, --all`           | `ls`                             | Include disabled, unapproved and skipped servers              |
| `--no-trunc`          | `tool ls`, `grep`                | Don't truncate descriptions                                   |
| `--arg <key=value>`   | `call`                           | Set one tool argument (repeatable; JSON values parse as JSON) |
| `--show-secrets`      | `inspect`, `server inspect`      | Show header and env values instead of `<redacted>`            |

Options can go anywhere on the line. `--` ends option parsing.

`--format` templates take docker-style field paths: `{{.name}}`, `{{.config.url}}`,
`{{.inputSchema.required}}`. A bare path (`name`) works too. Strings print raw;
other values print as JSON.

### Output

| Command                                            | stdout                                           |
| -------------------------------------------------- | ------------------------------------------------ |
| `ls`, `tool ls`, `grep`                            | Table (or JSON / template)                       |
| `inspect`, `config`                                | JSON (`config`: tables unless --format)          |
| `call`                                             | The tool's text content, raw                     |
| `skill cat`, `resource cat`                        | Raw file content                                 |
| `resource ls`, `resource template ls`, `prompt ls` | Table (or JSON / template)                       |
| `prompt get`                                       | `[role] text` per message (`--format json`: raw) |
| `complete`                                         | One value per line                               |
| `resource watch`, `log`                            | One line per notification until Ctrl-C           |
| `session`                                          | One JSON line per reply or event                 |
| `ping`                                             | `pong from <server> in <n> ms`                   |
| Errors and warnings                                | Always stderr                                    |

### Commands

#### List servers

```bash
mcp ls              # enabled servers: NAME, SCOPE, TRANSPORT, TOOLS, STATUS
mcp ls -a           # also disabled, unapproved (.mcp.json) and skipped servers
mcp ls -q           # names only, without connecting
mcp ls --format json
```

`ls` connects to every enabled server (in parallel, `MCP_CONCURRENCY`) to count
its tools. A server that fails shows its error in STATUS; one that needs a login
shows `auth required` and the `mcp auth login` command on stderr. The exit code
stays 0.

#### List and search tools

```bash
mcp tool ls                  # SERVER, TOOL, DESCRIPTION for every server
mcp tool ls github notion    # only these servers
mcp tool ls -q               # server/tool per line
mcp grep '*file*'            # tool names matching a glob (names only, not servers)
mcp grep 'read_*' --no-trunc --format json
```

#### Inspect a server or tool

```bash
mcp inspect github                    # scope, source file, config, status, instructions, tools
mcp inspect github/search_repos       # one tool: description and input schema
mcp inspect github search_repos       # same
mcp inspect github --format '{{.source}}'
```

Header and env values, URL credentials and query values, and the values of secret-looking
args (`--token`, `--api-key`, `--password`, `*secret*`, `-k`, `--header`/`-H`, and anything
after `Authorization:` or `Bearer `) print redacted unless you pass
`--show-secrets`.
`mcp server inspect` and `mcp tool inspect` are the same command restricted to one kind of target.

#### Call a tool

```bash
mcp call github search_repos '{"query": "mcp"}'   # inline JSON
mcp call github/search_repos '{"query": "mcp"}'   # slash form
mcp run github/search_repos --arg query=mcp       # --arg pairs; 'run' is an alias
mcp call server tool --arg limit=5 --arg deep=true # values that parse as JSON are JSON
cat args.json | mcp call server tool              # stdin when piped
mcp call server tool -                            # read stdin explicitly
```

`--arg` pairs override keys from inline or stdin JSON. With `--arg` and no JSON,
stdin is not read.

#### Where servers come from

```bash
mcp config
mcp config --format json
```

Shows each server's scope, status and source file, servers shadowed by a
higher-precedence scope, and every file searched.

#### Authenticate an HTTP Server

OAuth is supported for Streamable HTTP servers configured with a `url`. Stdio
and npx-based servers are expected to handle their own authentication.

Start authentication using the configured server name:

```bash
mcp auth login notion
```

The CLI prints a temporary loopback OAuth URL to stderr and waits for the
browser callback. Show the complete URL to the user and ask them to open it and
authenticate. Do not edit the URL or claim success until the login command
exits successfully.

After authenticating, check or use the server:

```bash
mcp auth status notion
mcp inspect notion
```

Use the same config option for authentication that you use for other commands:

```bash
mcp -c ~/.config/mcp/mcp_servers.json auth login notion
```

Credentials are stored in one file per server under `~/.config/mcp/oauth/`,
encrypted with AES-256-GCM. The files only hold ciphertext; the single master
key that decrypts them lives in the operating system secure store (macOS
Keychain, libsecret, Windows Credential Manager), so a Keychain prompt appears
at most once per `mcp` run instead of once per server; background daemons
receive the key from the command that starts them. Each file records which
key store holds its key. Systems without a secure store (or with
`MCP_OAUTH_KEY_STORE=file`) keep the master key in
`~/.config/mcp/oauth/master.key` instead, which protects credentials no better
than file permissions.

Credentials saved by earlier versions (one secure store item or plaintext file
per server) are encrypted into the new format the first time they are read.

On macOS, the Keychain ties the master key to the binary's code signature.
Release binaries are ad-hoc signed, so every new version (and every local build)
counts as a new app and asks for your login password again. If you build from
source, sign builds with a stable local identity so "Always Allow" sticks:

```bash
bun run sign:setup   # once: creates the "mcp-cli local" code-signing identity
bun run build
bun run sign         # signs dist/mcp

# Replace the installed binary with a new file; copying over it in place makes
# macOS kill the new binary on launch (it checks the old signature it cached)
cp dist/mcp ~/.local/bin/mcp.new && mv ~/.local/bin/mcp.new ~/.local/bin/mcp
```

The first run of a newly signed binary prompts once more; choose "Always Allow"
and later signed builds won't ask again. Set
`MCP_CODESIGN_IDENTITY` to use a different certificate name. To remove the
identity, delete the "mcp-cli local" certificate and key in Keychain Access.

When a server needs authentication, `mcp ls`, `mcp tool ls` and `mcp grep` still list
the other servers and exit 0; `ls` shows `auth required` in STATUS and prints the
`mcp auth login <server>` command. `call` and `inspect` on that server exit 4.

#### Read Server Skills

Servers that implement the MCP Skills extension
([SEP-2640](https://modelcontextprotocol.io/seps/2640-skills-extension))
publish skills as resources. `mcp inspect <server>` shows a `skillCount` for
those servers, and `mcp` reads skills the same way an
agent reads local `SKILL.md` files:

```bash
# Skills from every server that publishes them
$ mcp skill ls
docs
  • deploy - How to deploy the docs site
    skill://deploy/SKILL.md

# One server, with file count and size
$ mcp skill ls docs
docs
  • deploy - How to deploy the docs site
    skill://deploy/SKILL.md (3 files, 4.2 KB)

# SKILL.md by name or URI, then a supporting file relative to the skill root
$ mcp skill cat docs deploy
$ mcp skill cat docs skill://deploy/SKILL.md
$ mcp skill cat docs deploy references/setup.md
```

`skill` checks each file against the server's skill entry: size, sha256 digest,
that the file is listed, and for `SKILL.md` that its frontmatter matches. A
mismatch fails with `SKILL_VERIFICATION_FAILED` (exit 2) and prints nothing.
Skills whose file list is `dynamic` are printed with an `unverified` warning on
stderr. A name shared by several skills fails with `AMBIGUOUS_SKILL`; use the
URI. Listings may be partial, so a skill missing from `skills` can still be
read by its `SKILL.md` URI.

`resource cat <server> <uri>` prints any resource as-is, without verification, on any
server; `-o <file>` writes it to a file instead, blobs base64-decoded.

#### Resources, Prompts, Completion, Logging and Ping

Every server primitive beyond tools has a command. Each checks the capability
the server declared before it sends anything, and says so plainly when it is
missing (`CAPABILITY_NOT_ADVERTISED`, exit 1). Lists walk every page by the
server's opaque `nextCursor`. A server error keeps its JSON-RPC code (exit 2).

```bash
$ mcp resource ls draw                         # resources/list (needs `resources`)
URI                       NAME        MIME            SIZE     DESCRIPTION
skill://draw/SKILL.md     SKILL.md    text/markdown   12.1 KB
...
$ mcp resource template ls draw                # resources/templates/list
$ mcp resource cat draw skill://draw/SKILL.md
$ mcp resource cat srv img://logo.png -o logo.png
$ mcp resource watch draw draw://boards/x/inbox   # one line per update, Ctrl-C to stop
$ mcp resource watch draw draw://boards/x/inbox --count 1 --timeout 30000
                                               # exit 0 on the first update, 1 if none in 30 s

$ mcp prompt ls srv                            # prompts/list; * marks a required argument
NAME     ARGUMENTS      DESCRIPTION
review   lang*, style   Review code in a language
$ mcp prompt get srv review lang=ts            # prompts/get; arguments are strings
[user] Review this ts code
$ mcp prompt get srv/review --arg lang=ts --format json

$ mcp complete srv review lang t               # completion/complete (needs `completions`)
ts
tsx
$ mcp complete srv 'file:///{path}' path src/  # a URI template completes a variable
$ mcp complete srv review style '' --arg lang=ts   # --arg pairs are context.arguments

$ mcp log srv debug                            # logging/setLevel, then notifications/message
$ mcp ping draw                                # one timed request
pong from draw in 98 ms
```

`--count n` exits 0 after n updates; `--timeout ms` stops after that long, and
exits 1 (`STREAM_TIMEOUT`) only when a `--count` was not reached. Together they
make `resource watch` an assertion a script or CI job can wait on.

**`session`: one connection, many operations.** Every other command makes one
request on its own connection, so a session's subscriptions and the
notifications that arrive between requests are out of a script's reach.
`mcp session <server>` holds one direct connection for as long as stdin stays
open. Each stdin line is one JSON operation; each stdout line is a reply
(matched by `id`) or an event:

```bash
$ mcp session draw
{"event":"ready","server":"draw","protocolVersion":"2025-11-25","era":"legacy","capabilities":{...}}
{"id":1,"op":"subscribe","uri":"draw://boards/x"}
{"id":1,"ok":true,"result":{"uri":"draw://boards/x","honored":true}}
{"id":2,"op":"call","tool":"draw","args":{"board":"x","ops":[...]}}
{"id":2,"ok":true,"result":{"content":[...]}}
{"event":"notification","time":"...","method":"notifications/resources/updated","params":{"uri":"draw://boards/x"}}
```

| Op            | Fields                                                                | Does                                                                                                                        |
| ------------- | --------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `call`        | `tool`, `args`                                                        | `tools/call`                                                                                                                |
| `read`        | `uri`                                                                 | `resources/read`                                                                                                            |
| `list`        | `what` (`tools` `resources` `templates` `prompts` `skills`), `cursor` | One page of that list; `skills` walks every page and answers `{supported, skills, invalid}`                                 |
| `subscribe`   | `uri`                                                                 | Legacy: `resources/subscribe`. Modern: one `subscriptions/listen` for that URI; `honored:false` when the server left it out |
| `unsubscribe` | `uri`                                                                 | Legacy: `resources/unsubscribe` (sent even if never subscribed). Modern: cancels that listen                                |
| `listen`      | `filter`                                                              | Modern only: `subscriptions/listen` with any filter, named by its `id`                                                      |
| `unlisten`    | `listen`                                                              | Cancels that listen                                                                                                         |
| `close`       |                                                                       | Releases everything and exits 0 (so does closing stdin)                                                                     |

Operations run concurrently, so match replies by `id`. A failed operation
replies `{"ok":false,"error":{"message","code"}}` and the session carries on.
Every notification is reported, `notifications/message` and unknown methods
included; `{"event":"closed"}` says the connection ended. Two sessions are two
clients, so a test can play a sender and a listener and check that the
listener hears each change exactly once, and nothing after it unsubscribes.

`complete` treats a target containing `://` or a `{variable}` as a resource
template (`ref/resource`) and anything else as a prompt name (`ref/prompt`).
`resource watch` and `log` keep their own connection (never the daemon) so that
notifications reach them; the first Ctrl-C unsubscribes and exits 0.

**Protocol eras.** `mcp` connects with the `initialize` handshake (revision
2025-11-25, the legacy era) unless `MCP_PROTOCOL` says otherwise: `auto` probes
`server/discover` and falls back to legacy, and a revision such as `2026-07-28`
requires it. `mcp server inspect <server>` shows the `era` and `protocolVersion`
in use. Revision 2026-07-28 removed three methods, and the commands follow the
negotiated revision:

| Command          | Legacy (2025-11-25)                                   | Modern (2026-07-28)                                                                                                     |
| ---------------- | ----------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `ping`           | `ping`                                                | `server/discover`, timed, and says so (there is no `ping`)                                                              |
| `resource watch` | `resources/subscribe`, then `resources/unsubscribe`   | `subscriptions/listen` with `resourceSubscriptions`; warns about URIs the acknowledgement left out; cancelled on Ctrl-C |
| `log`            | `logging/setLevel`, then each `notifications/message` | Refused: a server logs only inside a request whose `_meta` sets `io.modelcontextprotocol/logLevel`                      |

A missing resource is `-32002` from a legacy server and `-32602` from a modern one.

#### Complex Commands

For JSON arguments containing single quotes, special characters, or long text, use **stdin** to avoid shell escaping issues:

```bash
# Using a heredoc (no '-' needed with call subcommand)
mcp call server tool <<EOF
{"content": "Text with 'single quotes' and \"double quotes\""}
EOF

# From a file
cat args.json | mcp call server tool

# Using jq to build complex JSON
jq -n '{query: "mcp", filters: ["active", "starred"]}' | mcp call github search
```

**Why stdin?** Shell interpretation of `{}`, quotes, and special characters requires careful escaping. Stdin bypasses shell parsing entirely.

#### Advanced Chaining Examples

Chain multiple MCP calls together using pipes and shell tools:

```bash
# 1. Search and read: Find files matching pattern, then read the first one
mcp call filesystem search_files '{"path": "src/", "pattern": "*.ts"}' \
  | jq -r '.content[0].text | split("\n")[0]' \
  | xargs -I {} mcp call filesystem read_file '{"path": "{}"}'

# 2. Process multiple results: Read all matching files
mcp call filesystem search_files '{"path": ".", "pattern": "*.md"}' \
  | jq -r '.content[0].text | split("\n")[]' \
  | while read file; do
      echo "=== $file ==="
      mcp call filesystem read_file "{\"path\": \"$file\"}" | jq -r '.content[0].text'
    done

# 3. Extract and transform: Get repo info, extract URLs
mcp call github search_repositories '{"query": "mcp server", "per_page": 5}' \
  | jq -r '.content[0].text | fromjson | .items[].html_url'

# 4. Conditional execution: Check file exists before reading
mcp call filesystem list_directory '{"path": "."}' \
  | jq -e '.content[0].text | contains("README.md")' \
  && mcp call filesystem read_file '{"path": "./README.md"}'

# 5. Save output to file
mcp call github get_file_contents '{"owner": "user", "repo": "project", "path": "src/main.ts"}' \
  | jq -r '.content[0].text' > main.ts

# 6. Error handling in scripts
if result=$(mcp call filesystem read_file '{"path": "./config.json"}' 2>/dev/null); then
  echo "$result" | jq '.content[0].text | fromjson'
else
  echo "File not found, using defaults"
fi

# 7. Aggregate results from multiple servers
{
  mcp call github search_repositories '{"query": "mcp", "per_page": 3}'
  mcp call filesystem list_directory '{"path": "./src"}'
} | jq -s '.'
```

**Tips for chaining:**

- Use `jq -r` for raw output (no quotes)
- Use `jq -e` for conditional checks (exit code 1 if false)
- Use `2>/dev/null` to suppress errors when testing
- Use `| jq -s '.'` to combine multiple JSON outputs

## Configuration

### Config File Format

The CLI uses `mcp_servers.json`, compatible with Claude Desktop, Gemini or VS Code:

```json
{
  "mcpServers": {
    "local-server": {
      "command": "node",
      "args": ["./server.js"],
      "env": {
        "API_KEY": "${API_KEY}"
      },
      "cwd": "/path/to/directory"
    },
    "remote-server": {
      "url": "https://mcp.example.com",
      "headers": {
        "Authorization": "Bearer ${TOKEN}"
      }
    }
  }
}
```

**Environment Variable Substitution:** Use `${VAR_NAME}` syntax anywhere in the config. Values are substituted at load time. By default, missing environment variables cause an error with a clear message. Set `MCP_STRICT_ENV=false` to use empty values instead (with a warning).

### Tool Filtering

Restrict which tools are available from a server using `allowedTools` and `disabledTools`:

```json
{
  "mcpServers": {
    "filesystem": {
      "command": "npx",
      "args": ["-y", "@modelcontextprotocol/server-filesystem", "."],
      "allowedTools": ["read_file", "list_directory"],
      "disabledTools": ["delete_file"]
    }
  }
}
```

**Rules:**

- `allowedTools`: Only tools matching these patterns are available (supports glob: `*`, `?`)
- `disabledTools`: Tools matching these patterns are excluded
- **`disabledTools` takes precedence** over `allowedTools`
- Filtering applies globally to all CLI operations (ls, tool ls, inspect, grep, call)

**Examples:**

```json
// Only allow read operations
"allowedTools": ["read_*", "list_*", "search_*"]

// Allow all except destructive operations
"disabledTools": ["delete_*", "write_*", "create_*"]

// Combine: allow file operations but disable delete
"allowedTools": ["*file*"],
"disabledTools": ["delete_file"]
```

### Disabling Servers

Set `"enabled": false` to hide a server from every command without deleting its
config. Useful for OAuth servers you don't want to keep logged in to:

```json
{
  "mcpServers": {
    "notion": {
      "url": "https://mcp.notion.com/mcp",
      "enabled": false
    }
  }
}
```

Disabled servers are skipped by `ls`, `tool ls` and `grep` (`ls -a` shows them); `inspect` shows them; `call` and `auth`
fail with `SERVER_DISABLED`. Omit the field or set it to `true` to re-enable.

### Config Resolution

With `-c/--config <path>` or `MCP_CONFIG_PATH`, only that file is used, and a missing
`${VAR}` in it is an error (unless `MCP_STRICT_ENV=false`).

Otherwise `mcp` merges these sources. On a name clash the first wins, mirroring Claude Code:

| Scope     | Source                                                                                     |
| --------- | ------------------------------------------------------------------------------------------ |
| `local`   | `~/.claude.json` → `projects[<cwd or nearest ancestor>].mcpServers`                        |
| `project` | `.mcp.json` in the current directory and each parent up to the git root (nearer wins)      |
| `user`    | `~/.claude.json` → top-level `mcpServers`                                                  |
| `file`    | The first of `./mcp_servers.json`, `~/.mcp_servers.json`, `~/.config/mcp/mcp_servers.json` |

- Claude Code entries are `{ "type": "stdio", "command", "args", "env" }` or
  `{ "type": "http", "url", "headers" }`. `"type": "sse"` servers are skipped: use a
  streamable HTTP URL instead.
- `.mcp.json` servers start only when Claude Code would start them: approved by
  `enableAllProjectMcpServers` or `enabledMcpjsonServers` in `~/.claude/settings.json` or
  the `~/.claude.json` project entry. A repo's own `.claude/settings.json` and
  `.claude/settings.local.json` count only once you have accepted Claude Code's trust dialog
  for that repository: `projects["<git root>"].hasTrustDialogAccepted` in `~/.claude.json`
  (the folder itself outside a repository). As in Claude Code, trusting a parent folder
  does not count, so a repo cloned under a trusted folder cannot approve its own commands.
  Others show as `unapproved` in `mcp ls -a`; `disabledMcpjsonServers` marks them
  `disabled`.
- A linked worktree uses its main checkout's trust only when its `.git` is a regular file
  (not a symlink), the admin dir it names is `<main>/.git/worktrees/<name>`, and that admin
  dir's `gitdir` record, which lives in the main repository, names this very folder. Any
  other `.git` (a symlink to a real worktree's `.git`, a hand-made file, a symlinked admin
  dir) is keyed on the folder itself, so it borrows no trust. Known limit, as in git: after
  `rm -rf` of a worktree (without `git worktree remove`), a folder recreated at that exact
  path counts as the worktree until `git worktree prune`.
- `./mcp_servers.json` (in the current folder) is gated exactly like `.mcp.json`: its
  servers run only when approved by the same settings, under the same trust rule, and
  `disabledMcpjsonServers` disables them. Otherwise they show as `unapproved`. A folder can
  arrive in a clone, an archive or a sync, so its config must not start commands or send
  `${VAR}` headers on its own. This includes this repository's own committed
  `mcp_servers.json`: in a fresh clone, approve it or run `mcp -c mcp_servers.json ...`. With
  `MCP_NO_CLAUDE=1` there is no approval, so it stays `unapproved`. `~/.mcp_servers.json`,
  `~/.config/mcp/mcp_servers.json` and a file named with `-c`/`MCP_CONFIG_PATH` are your own
  choice and are never gated.
- The variables that choose config (`MCP_CONFIG_PATH`, `MCP_CLAUDE_CONFIG`,
  `CLAUDE_CONFIG_DIR`) are read from your environment only: the binary and the installed
  script do not load the current folder's `.env` (see [Installation](#1-installation) for
  the ways of starting `mcp` that do).
- A server name may not contain `/`, `\` or control characters (names become daemon socket
  file names); a discovered one is `skipped`, and `-c` refuses the file.
- An entry that cannot run (`unapproved`, `skipped`) never hides a working lower-scope
  server of the same name; `mcp ls -a` and `mcp config` show it as shadowed.
- Local scope uses the `~/.claude.json` project entry for the current directory, else the
  nearest parent up to the git root, never above it.
- A project entry's `disabledMcpServers` (Claude Code's `/mcp` disable) disables those servers.
- `${VAR}` and `${VAR:-default}` expand in every source; the default applies only when
  `VAR` is unset (an empty value counts as set, as in Claude Code). A discovered server with a
  missing variable is `skipped`; the rest still load. A missing or malformed
  `~/.claude.json` is ignored.
- `CLAUDE_CONFIG_DIR` moves Claude Code's config as it does for Claude Code
  (`$CLAUDE_CONFIG_DIR/.claude.json`, `$CLAUDE_CONFIG_DIR/settings.json`).
  `MCP_CLAUDE_CONFIG` names a claude.json file directly; `MCP_NO_CLAUDE=1` turns discovery off.
- OAuth credentials and HTTP daemons are keyed by the file a server came from, its name and
  URL. A stdio daemon is per working directory and runs its server there, so relative args
  such as `server-filesystem .` resolve where you ran `mcp`.
- A stdio server's stderr is shown only with `-d`; it is kept for error messages.

Run `mcp config` to see every server's scope and source and the files searched.

### Environment Variables

| Variable              | Description                                                                   | Default                        |
| --------------------- | ----------------------------------------------------------------------------- | ------------------------------ |
| `MCP_CONFIG_PATH`     | Use only this config file (like `-c`)                                         | (none)                         |
| `MCP_NO_CLAUDE`       | `1` disables Claude Code config discovery                                     | (unset)                        |
| `CLAUDE_CONFIG_DIR`   | Claude Code config dir (`.claude.json`, settings)                             | `~/.claude`, `~`               |
| `MCP_CLAUDE_CONFIG`   | Path of the claude.json file to read                                          | `~/.claude.json`               |
| `MCP_DEBUG`           | Enable debug output                                                           | `false`                        |
| `NO_COLOR`            | Disable colored output                                                        | (unset)                        |
| `MCP_TIMEOUT`         | Request timeout (seconds)                                                     | `1800` (30 min)                |
| `MCP_CONNECT_TIMEOUT` | Connect timeout (seconds), capped by `MCP_TIMEOUT`                            | `30` HTTP, `MCP_TIMEOUT` stdio |
| `MCP_CONCURRENCY`     | Servers processed in parallel (not a limit on total)                          | `5`                            |
| `MCP_MAX_RETRIES`     | Retry attempts for transient errors (0 = disable)                             | `3`                            |
| `MCP_RETRY_DELAY`     | Base retry delay (milliseconds)                                               | `1000`                         |
| `MCP_STRICT_ENV`      | Error on missing `${VAR}` in a `-c` config                                    | `true`                         |
| `MCP_NO_DAEMON`       | Disable connection caching (force fresh connections)                          | `false`                        |
| `MCP_PROTOCOL`        | `legacy`, `auto`, or a revision (`2026-07-28`); not `legacy` skips the daemon | `legacy`                       |
| `MCP_DAEMON_TIMEOUT`  | Idle timeout for cached connections (seconds)                                 | `60`                           |
| `MCP_OAUTH_KEY_STORE` | Where the OAuth master key lives: `os` or `file`                              | `os` if available              |
| `MCP_OAUTH_DIR`       | Directory for encrypted OAuth credential files                                | `~/.config/mcp/oauth`          |

## Using with AI Agents

`mcp` is designed to give AI coding agents access to MCP (Model Context Protocol) servers. MCP enables AI models to interact with external tools, APIs, and data sources through a standardized protocol.

### Why MCP + CLI?

Traditional MCP integration loads full tool schemas into the AI's context window, consuming thousands of tokens. The CLI approach:

- **On-demand loading**: Only fetch schemas when needed
- **Token efficient**: Minimal context overhead
- **Shell composable**: Chain with `jq`, pipes, and scripts
- **Scriptable**: AI can write shell scripts for complex workflows

### Option 1: System Prompt Integration

Add this to your AI agent's system prompt for direct CLI access:

````markdown
## MCP Servers

You have access to MCP servers via the `mcp` CLI.

```bash
mcp ls                                  # Servers: scope, transport, tool count, status
mcp tool ls [server]                    # Tools with descriptions
mcp grep "<pattern>"                    # Search tool names
mcp inspect <server>/<tool>             # Tool schema as JSON
mcp call <server> <tool> '{...}'         # Call with JSON args (or pipe JSON on stdin)
mcp call <server>/<tool> --arg k=v      # Call with key=value args
mcp auth login <server>                 # Start OAuth login when required
mcp skill ls [server]                   # Skills servers publish
mcp skill cat <server> <name> [file]    # Read a skill file
```

Workflow: `mcp tool ls` or `mcp grep` to find a tool, `mcp inspect server/tool` for its
schema, then `mcp call`. If a server shows `auth required`, run `mcp auth login <server>`,
show the printed URL to the user, and wait for them to authenticate.

| Wrong                  | Error              | Fix                    |
| ---------------------- | ------------------ | ---------------------- |
| `mcp server tool`      | AMBIGUOUS_COMMAND  | `mcp call server tool` |
| `mcp exec server tool` | UNKNOWN_SUBCOMMAND | `mcp call`             |
| `mcp info server`      | UNKNOWN_SUBCOMMAND | `mcp inspect server`   |
````

### Option 2: Agents Skill

For code agents that support Agent Skills, like Gemini CLI, OpenCode or Claude Code, you can use the mcp-cli skill to interface with MCP servers. The skill is at [skills/mcp-cli/SKILL.md](./skills/mcp-cli/SKILL.md).

Copy the `skills/mcp-cli/` directory into your agent's skills directory.

## Architecture

### Connection Pooling (Daemon)

By default, the CLI uses **lazy-spawn connection pooling** to avoid repeated MCP server startup latency:

```
┌────────────────────────────────────────────────────────────────────┐
│                        First CLI Call                              │
│   $ mcp inspect server                                             │
└────────────────────────────────────────────────────────────────────┘
                               │
                               ▼
┌────────────────────────────────────────────────────────────────────┐
│ Check: /tmp/mcp-cli-{uid}/server.sock exists?                      │
└────────────────────────────────────────────────────────────────────┘
         │                                    │
         │ NO                                 │ YES
         ▼                                    ▼
┌─────────────────────────┐      ┌───────────────────────────────────┐
│ Fork background daemon  │      │ Connect to existing socket        │
│ ├─ Connect to MCP server│      │ ├─ Send request via IPC           │
│ ├─ Create Unix socket   │      │ ├─ Receive response               │
│ └─ Start 60s idle timer │      │ └─ Daemon resets idle timer       │
└─────────────────────────┘      └───────────────────────────────────┘
         │                                    │
         └────────────────┬───────────────────┘
                          ▼
┌────────────────────────────────────────────────────────────────────┐
│ On idle timeout (60s): Daemon self-terminates, cleans up files    │
└────────────────────────────────────────────────────────────────────┘
```

**Key features:**

- **Automatic**: No manual start/stop needed
- **Per-server**: Each MCP server gets its own daemon
- **Stale detection**: Config changes trigger re-spawn
- **Fast fallback**: 5s spawn timeout, then direct connection; daemon IPC calls use `MCP_TIMEOUT`

**Control via environment:**

```bash
MCP_NO_DAEMON=1 mcp ls           # Force fresh connections
MCP_DAEMON_TIMEOUT=120 mcp ls    # 2 minute idle timeout
mcp -d inspect github            # See daemon debug output
```

### Connection Model (Direct)

When daemon is disabled (`MCP_NO_DAEMON=1`), the CLI uses a **lazy, on-demand connection strategy**. Server connections are only established when needed and closed immediately after use.

```
┌─────────────────────────────────────────────────────────────────┐
│                         USER REQUEST                            │
└─────────────────────────────────────────────────────────────────┘
                                │
              ┌─────────────────┼─────────────────┐
              │                 │                 │
              ▼                 ▼                 ▼
    ┌─────────────────┐ ┌─────────────────┐ ┌─────────────────┐
    │   mcp ls      │ │ mcp grep        │ │ mcp call        │
    │   (list all)    │ │   "*pattern*"   │ │  server tool {} │
    └─────────────────┘ └─────────────────┘ └─────────────────┘
              │                 │                 │
              ▼                 ▼                 ▼
    ┌─────────────────┐ ┌─────────────────┐ ┌─────────────────┐
    │  Connect to ALL │ │  Connect to ALL │ │  Connect to ONE │
    │  servers (N)    │ │  servers (N)    │ │  server only    │
    └─────────────────┘ └─────────────────┘ └─────────────────┘
              │                 │                 │
              ▼                 ▼                 ▼
         List tools       Search tools       Execute tool
              │                 │                 │
              ▼                 ▼                 ▼
    ┌─────────────────────────────────────────────────────────────┐
    │                    CLOSE CONNECTIONS                        │
    └─────────────────────────────────────────────────────────────┘
```

**When are servers connected?**

| Command                         | Servers Connected         |
| ------------------------------- | ------------------------- |
| `mcp ls`, `mcp tool ls`         | All N servers in parallel |
| `mcp grep "*pattern*"`          | All N servers in parallel |
| `mcp inspect <server>`          | Only the specified server |
| `mcp inspect <server>/<tool>`   | Only the specified server |
| `mcp call <server> <tool> '{}'` | Only the specified server |

### Error Handling & Retry

The CLI includes **automatic retry with exponential backoff** for transient failures.

**Transient errors (auto-retried):**

- Network: `ECONNREFUSED`, `ETIMEDOUT`, `ECONNRESET`
- HTTP: `502`, `503`, `504`, `429`

**Non-transient errors (fail immediately):**

- Config: Invalid JSON, missing fields
- Auth: `401`, `403`
- Tool: Validation errors, not found

## Development

### Prerequisites

- [Bun](https://bun.sh/) ~1.4.4 (pinned in `mise.toml`; run `mise install` if you use [mise](https://mise.jdx.dev/))

### Setup

```bash
bun install https://github.com/redaphid/mcp-cli
```

### Commands

```bash
# Run in development
bun run dev

# Type checking
bun run typecheck

# Linting (oxlint) and formatting (oxfmt)
bun run lint
bun run lint:fix
bun run fmt
bun run fmt:check

# Run all tests (unit + integration)
bun test

# Run only unit tests (fast)
bun run test:unit

# Run integration tests (requires MCP server, ~35s)
bun test tests/integration/

# Build single executable
bun run build

# Build for all platforms
bun run build:all
```

### Local Testing

Test the CLI locally without compiling by using `bun link`:

```bash
# Link the package globally (run once)
bun link

# Now you can use 'mcp' anywhere
mcp --help
mcp call filesystem read_file '{"path": "./README.md"}'

# Or run directly during development
bun run dev --help
bun run dev inspect filesystem
```

To unlink when done:

```bash
bun unlink
```

### Releasing

Releases are automated via GitHub Actions. Run the release script from a clean `main`:

```bash
./scripts/release.sh 0.7.0
```

It bumps `package.json` and `src/version.ts`, rolls `CHANGELOG.md`'s `[Unreleased]` section
under the new version, runs typecheck, lint, format check and unit tests, commits, tags
`v0.7.0` and pushes. The tag starts the Release workflow, which tests, builds the four
binaries, publishes the GitHub release with `checksums.txt`, then regenerates
`Formula/mcp.rb` (the Homebrew tap), installs it on a macOS runner, and commits it to `main`.

To redo a failed run, start the Release workflow by hand (Actions, Release, Run workflow)
with the existing tag. To regenerate the formula yourself:

```bash
gh release download v0.7.0 --pattern checksums.txt
scripts/update-formula.sh v0.7.0 checksums.txt
```

### Error Messages

All errors include actionable recovery suggestions, optimized for both humans and AI agents:

```
Error [AMBIGUOUS_COMMAND]: Ambiguous command: did you mean to call a tool or inspect it?
  Details: Received: mcp filesystem read_file
  Suggestion: Use 'mcp call filesystem read_file' to execute, or 'mcp inspect filesystem/read_file' to view its schema

Error [UNKNOWN_SUBCOMMAND]: Unknown command: "exec"
  Details: Valid commands: server, tool, skill, resource, auth, ls, servers, tools, inspect, call, run, grep, search, config, version, help
  Suggestion: Did you mean 'mcp call'?

Error [SERVER_NOT_FOUND]: Server "github" not found in config
  Details: Available servers: filesystem, sqlite
  Suggestion: Use one of: mcp inspect filesystem, mcp inspect sqlite

Error [TOOL_NOT_FOUND]: Tool "search" not found in server "filesystem"
  Details: Available tools: read_file, write_file, list_directory (+5 more)
  Suggestion: Run 'mcp tool ls filesystem' to see all available tools

Error [INVALID_JSON_ARGUMENTS]: Invalid JSON in tool arguments
  Details: Parse error: Unexpected identifier "test"
  Suggestion: Arguments must be valid JSON. Use single quotes: '{"key": "value"}'
```

## License

MIT License - see [LICENSE](LICENSE) for details.

## Contributing

Contributions are welcome! Please feel free to submit a Pull Request.

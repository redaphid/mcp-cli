---
name: mcp-cli
description: |
  Interface for MCP (Model Context Protocol) servers through the docker-style `mcp` command. Use when you need to interact with external tools, APIs, or data sources through MCP servers; run `mcp ls` and `mcp tool ls` to see what is available.
metadata:
  version: '2.0.0'
---

# mcp

Access MCP servers through the command line. MCP enables interaction with external systems like GitHub, filesystems, databases, and APIs.

When asked to use this skill, run `mcp ls` first to see which servers are available. `mcp` finds the servers Claude Code uses from the current directory (`~/.claude.json`, `.mcp.json`) plus `mcp_servers.json`, with no flags.

## Commands

| Command                                     | Output                                                                |
| ------------------------------------------- | --------------------------------------------------------------------- |
| `mcp ls`                                    | Servers: NAME, SCOPE, TRANSPORT, TOOLS, STATUS (`-a` all, `-q` names) |
| `mcp tool ls [server...]`                   | Tools: SERVER, TOOL, DESCRIPTION (`-q` gives `server/tool`)           |
| `mcp grep "<pattern>"`                      | Tools whose name matches a glob                                       |
| `mcp inspect <server>`                      | Server JSON: scope, source file, config, instructions, tools          |
| `mcp inspect <server>/<tool>`               | Tool JSON: description and input schema                               |
| `mcp call <server> <tool> '<json>'`         | Call a tool; JSON inline, on stdin, or as `--arg key=value`           |
| `mcp auth <login\|logout\|status> <server>` | Manage OAuth tokens only (see [Authentication](#authentication))      |
| `mcp skill ls [server]`                     | List skills servers publish (see [Server skills](#server-skills))     |
| `mcp skill search <query> [server]`         | Rank skills by name then description (listing only, no fetch)         |
| `mcp skill cat <server> <name\|uri> [file]` | Print a skill's `SKILL.md`, or one of its files, verified             |
| `mcp resource cat <server> <uri>`           | Print any resource as-is, unverified                                  |
| `mcp config`                                | Where each server comes from, and the files searched                  |

`--format json` (or a template like `'{{.name}}'`) works on `ls`, `tool ls`, `grep`, `inspect`, `config`. `mcp <command> --help` shows usage.

## Workflow

1. **Discover**: `mcp ls` → servers and their status
2. **Explore**: `mcp tool ls <server>` or `mcp grep "*keyword*"`
3. **Inspect**: `mcp inspect <server>/<tool>` → JSON schema
4. **Execute**: `mcp call <server> <tool> '<json>'`

## Server skills

Some servers publish skills (MCP Skills extension); `mcp inspect <server>` shows a `skillCount` for them. Treat a server skill like a local `SKILL.md`: read it when its description matches the task, then read only the supporting files it points to.

1. **List**: `mcp skill ls <server>` → name, description, `SKILL.md` URI, file count
2. **Search**: `mcp skill search <query> [server]` → skills ranked by name, then description
3. **Read**: `mcp skill cat <server> <name>` → the skill's `SKILL.md`
4. **Follow links**: a relative link like `references/setup.md` → `mcp skill cat <server> <name> references/setup.md`

A skill scoped to a board shows as `board/name`; pass `board/name` to `skill cat` to pick between boards with a shared name.

Every file is checked against the server's digest. Never fall back to `resource cat` to get around `SKILL_VERIFICATION_FAILED`; report it instead. A `dynamic` skill prints with an `unverified` warning. When a name matches several skills (`AMBIGUOUS_SKILL`), pass the `SKILL.md` URI instead.

## Authentication

`mcp ls` shows `auth required` for a server that needs an OAuth login. `mcp auth status <server>` reports only the OAuth token `mcp` stores for that server:

| Server config                                      | Auth                                        | `auth status`                                      |
| -------------------------------------------------- | ------------------------------------------- | -------------------------------------------------- |
| `url` only, OAuth                                  | Browser login via `mcp auth login <server>` | Meaningful: `not authenticated` → run `auth login` |
| `url` only, public (e.g. `deepwiki`)               | None                                        | Always `not authenticated`; **ignore it**          |
| `url` + `headers` (e.g. `Authorization`, API keys) | Static token from the config/env            | Always `not authenticated`; **ignore it**          |
| `command` (+ `env`)                                | stdio process; credentials via its env      | Not applicable (errors)                            |

`mcp inspect <server>` shows the config shape with header and env values redacted.

### OAuth login

When a command fails with `AUTH_ERROR` (exit code `4`):

1. Run `mcp auth login <server>`, passing the same `-c <path>` option if the original command used one.
2. Capture the authorization URL printed to stderr.
3. Show the complete URL to the user and ask them to open it and authenticate.
4. Keep the login process running while the user completes authentication; it is waiting for the loopback callback.
5. Only report success after the command exits successfully.
6. Retry the original command.

Do not open the URL silently or claim authentication succeeded merely because a URL was printed.

## Examples

```bash
mcp ls
mcp tool ls filesystem
mcp inspect filesystem/read_file
mcp call filesystem read_file '{"path": "./README.md"}'
mcp call filesystem/read_file --arg path=./README.md
cat args.json | mcp call filesystem read_file
mcp grep "*file*" -q
mcp inspect github --format '{{.source}}'

# call prints raw text, so it pipes
mcp call filesystem search_files '{"path": ".", "pattern": "*.md"}' \
  | head -1 \
  | xargs -I {} mcp call filesystem read_file '{"path": "{}"}'
```

## Options and environment

| Flag / variable   | Purpose                                                     |
| ----------------- | ----------------------------------------------------------- |
| `-c <path>`       | Use only this config file (`MCP_CONFIG_PATH` does the same) |
| `-d`              | Debug logging to stderr                                     |
| `MCP_NO_CLAUDE=1` | Ignore Claude Code's config                                 |
| `MCP_NO_DAEMON=1` | Disable connection caching                                  |
| `MCP_TIMEOUT`     | Request timeout in seconds (default 1800)                   |

## Common Errors

| Wrong command                                  | Error                     | Fix                                                           |
| ---------------------------------------------- | ------------------------- | ------------------------------------------------------------- |
| `mcp server tool`                              | AMBIGUOUS_COMMAND         | `mcp call server tool` or `mcp inspect server/tool`           |
| `mcp info server`                              | UNKNOWN_SUBCOMMAND        | `mcp inspect server` (the error suggests the closest command) |
| `mcp call server`                              | MISSING_ARGUMENT          | Add the tool name                                             |
| `mcp call server tool {bad}`                   | INVALID_JSON_ARGUMENTS    | Valid JSON, or `--arg key=value`                              |
| `mcp call` on an unapproved `.mcp.json` server | SERVER_UNAPPROVED         | Approve it in Claude Code                                     |
| `mcp skill cat server name`                    | SKILL_NOT_FOUND           | `mcp skill ls server`, or pass the skill's `SKILL.md` URI     |
| `mcp skill cat server name`                    | SKILLS_NOT_SUPPORTED      | Server publishes no skills; `mcp resource cat server <uri>`   |
| `mcp skill cat server name`                    | SKILL_VERIFICATION_FAILED | Content doesn't match the server's digest; don't use it       |

## Exit Codes

- `0`: Success
- `1`: Client error (bad args, missing config)
- `2`: Server error (tool failed, skill verification failed)
- `3`: Network error
- `4`: Authentication error (run the OAuth login flow)

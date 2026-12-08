# Experiment: mcp-cli against the Draw MCP server

Date: 2026-12-07. CLI: `main` at `1f61c83` (run as `bun run src/index.ts`). Bun 1.x, WSL2 Linux.
Board picture of these results: board `mcp-cli`, frame `cli-lab`.

Two routes to the same server:

- **direct**: `https://draw.hypnodroid.com/mcp` (Streamable HTTP, Cloudflare Access OAuth).
- **soul**: a local metamcp aggregator (no auth; Draw's tools appear as `draw__*` next to 250+ other tools).

Config used (`-c cfg.json`):

```json
{
  "mcpServers": {
    "draw": { "url": "https://draw.hypnodroid.com/mcp" },
    "soul": { "url": "http://localhost:<port>/metamcp/<namespace>/mcp" }
  }
}
```

Only `main` was tested, so the command names are the old ones (`info`, `read`, `skills`). The docker-style surface from #2 (`ls`, `tool ls`, `inspect`) was not part of this run.

**Protocol era.** Draw answered the legacy `initialize` handshake and `ping`, so this run is against the 2025-11-25 revision. Revision 2026-07-28 removes `initialize`, `ping`, `logging/setLevel` and `resources/subscribe` (see [`docs/mcp/overview.md`](../mcp/overview.md), "Changelog vs 2025-11-25"). Asks below say which revision they belong to.

## Results

| #   | Experiment                         | Command (abridged)                                                                                                               | Exit      | Verdict                                                                                                                                                                                                                    |
| --- | ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- | --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | List servers and tools             | `mcp-cli -c cfg.json`                                                                                                            | 0         | pass. Unauthenticated draw shows `<auth required: run 'mcp-cli auth login draw'>`. After login: draw's instructions, `Skills: 19`, 21 tools. Tool order follows the server, so soul's order changes between runs.          |
| 2   | Server info and instructions       | `info draw`                                                                                                                      | 0         | pass. Full instructions (1293 chars) and the skill count are printed.                                                                                                                                                      |
| 3   | Tool schema                        | `info draw read`; `info soul` summary                                                                                            | 0         | rough. The summary renders `anyOf` as `area (any, optional)` and hides enums and defaults. The full schema view is fine.                                                                                                   |
| 4   | grep                               | `grep 'draw__*'`; `grep read`                                                                                                    | 0         | pass. Matches tool names only, as documented. Each line includes the description without `-d`. `grep` waits for every server (13 s with soul in config).                                                                   |
| 5   | OAuth login                        | `auth login draw`                                                                                                                | 1, then 0 | rough. See "OAuth" below.                                                                                                                                                                                                  |
| 6   | Auth status                        | `auth status draw`                                                                                                               | 0         | rough. Prints `not authenticated` with exit 0, so a script cannot branch on it.                                                                                                                                            |
| 7   | Read-only call                     | `call draw read '{"boards":true,"limit":3}'`; `read` frame `plan` with `"board":"mcp-cli"`                                       | 0         | pass.                                                                                                                                                                                                                      |
| 8   | Write call                         | `call draw draw '{"board":"mcp-cli","ops":[...]}'` (rectangle + "via mcp-cli" in frame `cli-lab`)                                | 0         | pass. seq 157. Second write via daemon and stdin: seq 161.                                                                                                                                                                 |
| 9   | Tool error result                  | `call draw open '{"boardName":"mcp-cli"}'` (no avatar); `call soul draw__read '{"guide":"nope"}'`                                | **0**     | **fail**. The server returns `isError: true`; the CLI prints the error text to **stdout** and exits 0.                                                                                                                     |
| 10  | Image result                       | `call draw read '{"board":"mcp-cli","area":{"frame":"cli-lab"},"as":"image"}'`                                                   | 0         | **fail**. The server returns `[image/png 82 KB, text 728 chars]`; the CLI prints only the text, with no sign that an image was dropped. An image-only result would dump the whole result as JSON with base64.              |
| 11  | Large text                         | `read` board `as:"text","detail":"json","maxLines":2000`                                                                         | 0         | pass. The server pages at about 24 KB (`427 more; pass offset=35`); the CLI prints it intact.                                                                                                                              |
| 12  | stdin and target forms             | `echo '{...}' \| call soul draw__read`, `... -`, `call soul/draw__read '{...}'`                                                  | 0         | pass.                                                                                                                                                                                                                      |
| 13  | Bad JSON                           | `call soul draw__read '{guide:limits}'`                                                                                          | 1         | pass. `INVALID_JSON_ARGUMENTS` with parse detail and a hint.                                                                                                                                                               |
| 14  | Bad arguments                      | `'{"bogus":1}'`, `'{"guide":"nope"}'`                                                                                            | 0         | rough. There is no client-side schema check. The server's validation error arrives as `isError` and hits bug 1.                                                                                                            |
| 15  | Unknown tool                       | `call soul draw__nope '{}'`; `call draw nope '{}'`                                                                               | 2         | rough. Direct: good `TOOL_NOT_FOUND` with the tool list. Through soul: `TOOL_EXECUTION_FAILED` with "Check tool arguments match the expected schema" (wrong suggestion), and 22 s (see bug 3).                             |
| 16  | Unknown server                     | `call nosuch x '{}'`                                                                                                             | 1         | pass. The suggestion `Use one of: mcp-cli soul` reads like a command.                                                                                                                                                      |
| 17  | Empty stdin                        | `call soul draw__read < /dev/null`                                                                                               | 0         | rough. Sends `{}` silently; the server answers `no board is open` (isError, exit 0).                                                                                                                                       |
| 18  | Session state                      | `call draw open ...` then `call draw read` without `board`                                                                       | 0         | rough. With `MCP_NO_DAEMON=1` every call is a new MCP session, so `open` never carries over (`no board is open`). With the daemon it does carry over. The same command sequence behaves differently depending on the mode. |
| 19  | Skills                             | `skills draw`; `skill draw draw`; `skill draw draw limits.md`                                                                    | 0         | pass. 19 skills, verified. Through soul: `does not advertise the skills extension` (metamcp drops it).                                                                                                                     |
| 20  | Resource read                      | `read draw skill://draw/limits.md`, `draw://boards/mcp-cli/inbox`, `ui://draw/board.html`, `skill://library/agent-card/SKILL.md` | 0         | pass direct. Through soul: every URI fails `Unknown resource` (exit 2, clean message), even ones metamcp lists. That is a metamcp bug.                                                                                     |
| 21  | List resources, templates, prompts | `resources draw`, `prompts draw`                                                                                                 | 1         | **fail** (missing). Parsed as an ambiguous `<server> <tool>`. There is no way to discover resources or prompts from the CLI.                                                                                               |
| 22  | Daemon                             | default mode, `info` and `call`                                                                                                  | 0         | pass for draw (warm call 222 ms). Soul's warm `info` stays at 13 s because the daemon does not cache `tools/list`.                                                                                                         |

## Top bugs, ranked

1. **`isError` results exit 0 and go to stdout.** `formatToolResult` (`src/output.ts:236`) never reads `isError`, and `callCommand` (`src/commands/call.ts`) always `console.log`s. Repro: `mcp-cli -c cfg.json call draw open '{"boardName":"mcp-cli"}'` prints `open refused: draw yourself first...` and exits 0. A raw SDK call shows `"isError": true`. Fix: when `result.isError`, write the text to stderr and exit `ErrorCode.SERVER_ERROR` (or a new TOOL_ERROR code). Draw returns all its refusals this way, so every scripted Draw call is affected.
2. **Non-text content is dropped silently.** `formatToolResult` keeps only `type === 'text'` when any text exists. Repro: `call draw read '{"board":"mcp-cli","area":{"frame":"cli-lab"},"as":"image"}'` returns an 82 KB PNG that never appears. `resource`, `resource_link` and `audio` blocks are lost the same way, and so is the result's `structuredContent` field (a field of the result, not a content block). Ask: print a stderr note per dropped block (`[image/png 82 KB omitted; use --json or --save-dir]`), add `--json` for the raw result, and add a way to write binary blocks to files.
3. **Unknown-tool detection matches a message string.** `call.ts` checks `errMsg.includes('unknown tool')`, but metamcp says `Unknown tool: draw__nope`, so the check misses. Fix: key on the JSON-RPC error code. An unknown tool is a protocol error, `-32602` Invalid params, in both revisions ([`docs/mcp/server-primitives.md`](../mcp/server-primitives.md), `CallToolResult`; [`docs/mcp/overview.md`](../mcp/overview.md), "Error codes"), not a message to match. The fallback also calls `listTools()` after the failure, which doubles the wait on a slow server (22 s through soul).
4. **Session semantics differ by mode.** Without the daemon each invocation is a fresh MCP session; with it, server-side session state (Draw's open board) persists across calls until the daemon idles out. Neither is documented. Ask: document it, and consider `--session <name>` or `--fresh` so a user can choose on purpose.
5. **The daemon does not cache `tools/list`.** Every `info`/`ls` round-trips to the server, even though Draw and metamcp advertise `tools.listChanged`. Metamcp's list costs about 12 s each time. Ask: cache the list in the daemon and invalidate it on `notifications/tools/list_changed`.
6. **`auth status` exits 0 when not authenticated.** Scripts cannot branch on the result. Ask: exit non-zero (AUTH_ERROR) when unauthenticated.
7. **The schema summary hides structure.** `anyOf` prints as `any`, and enums and defaults are not shown (`detail`, `as`, `guide` on Draw's `read`). Ask: print `area (object: {board} | {frame})` and `as (auto|text|image|both, default auto)`.

## OAuth

- Draw's auth server is Cloudflare Access (`<team>.cloudflareaccess.com`). Discovery, dynamic client registration and PKCE all worked with no special config.
- `auth login` prints the URL to stderr and does not open a browser. The callback listens on `127.0.0.1:<random>` for 5 minutes, hard-coded.
- Attempt 1 timed out: the owner was not at the PC within 5 minutes. The message was clear (`OAuth login timed out. Try again.`, exit 1). Attempt 2 succeeded once the owner approved on the PC (`Authenticated with draw`).
- Rough edges:
  - The loopback callback means the approving browser must be on this machine. An owner on a phone cannot approve. A device-code flow or a "paste the redirect URL" fallback would fix this.
  - Each attempt clears the bundle, so each retry registers a new OAuth client with Cloudflare Access.
  - Credentials are keyed by resolved config path + server name + URL (`getCredentialIdentity`). The same server in another config file needs a separate login.
  - The 5-minute window cannot be configured.
  - With `MCP_DEBUG=1`, the SDK warns `OAuthClientProvider does not implement saveDiscoveryState()/discoveryState()`.
  - On WSL, `Bun.secrets` throws `ERR_SECRETS_PLATFORM_ERROR` ("Cannot autolaunch D-Bus without X11 $DISPLAY"). The store falls back to `master.key` as designed. Worth a line in the README for WSL users.
  - The board's 140-character text cap meant the 377-character auth URL could not be posted on the board. I served a short loopback redirect instead.
- After login, the daemon path also worked with OAuth (the master-key handoff from #14).

## What Draw advertises (direct, from `initialize`)

- `serverInfo`: `inkfinity` 1.0.0. Instructions: 1293 chars. The CLI shows them in `info draw` and as a one-line preview in `ls`.
- Capabilities:

```json
{
  "experimental": { "claude/channel": {} },
  "prompts": { "listChanged": true },
  "resources": { "subscribe": true, "listChanged": true },
  "tools": { "listChanged": true },
  "extensions": { "io.modelcontextprotocol/skills": {} }
}
```

- Missing: `completions`, `logging`. Both `completion/complete` and `logging/setLevel` return `Method not found`. `ping` works (100 ms).
- Tools: 21 (`feedback open draw link export skill read image lanes present viewport name send say listener share set_access show_board board_state board_push theme`). Soul's proxied copy has 20 (no `feedback`), and its `read` schema lacks `board`, `agent` and `boards`, although the server accepts them.
- Resources: 34. These are `skill://draw/*` (17 files), `skill://draw-lanes|draw-status|listen|zooming-infographic|diagram-principles/SKILL.md`, `skill://gif/*` scripts, and `ui://draw/board.html` (`text/html;profile=mcp-app`, an MCP App).
- Resource templates: 2. `skill://library/{name}/{+path}` (library skills, readable, e.g. `agent-card`) and `draw://boards/{board}/inbox` (returns `{"sends":[...]}`). **Reading the inbox acks Sends**, so a resource read has a side effect.
- Prompts: 7, none with arguments: `draw`, `draw-lanes`, `draw-status`, `listen`, `zooming-infographic`, `diagram-principles`, `gif`.
- Through metamcp the same server shows `resources:{}`, `prompts:{}`, `tools:{listChanged}`, no skills extension, 47 resources and 15 prompts (merged with another server's). Resource reads fail there.

## Latency (median of 3, ms)

| Route          | cold `info` | warm `info` (daemon) | cold `call` | warm `call` (daemon) |
| -------------- | ----------- | -------------------- | ----------- | -------------------- |
| direct draw    | 1114        | 370                  | 1158        | 222                  |
| soul (metamcp) | 12618       | 13007                | 12310       | 285                  |

- Direct connect (Cloudflare Access + OAuth): about 1.9 s in a raw SDK probe. Draw `ping`: 100 ms.
- Soul: a raw SDK connect takes 62 ms, but the first request on a session and every `tools/list` take about 12 s inside metamcp (the same for tools of other servers). The CLI adds almost nothing: only 0.25 s of CPU.

## Asks for the resource/prompt lane

1. `resource ls <server>`: list `resources/list` (uri, name, mimeType, size), paginated (follow `nextCursor`). Draw has 34; metamcp has 47.
2. `resource templates <server>`: list `resources/templates/list`. Draw has 2.
3. `resource read <server> <uri>`: the existing `read`, plus `-o/--output <file>` for blob contents, and a stderr warning when a server documents reads with side effects (Draw's inbox acks).
4. `resource subscribe <server> <uri>` (2025-11-25 only): Draw advertises `subscribe`. Stream `notifications/resources/updated` until Ctrl-C (useful for the inbox). This needs the daemon or a long-lived process. On 2026-07-28 servers `resources/subscribe` is gone; the same command opens a `subscriptions/listen` request instead ([`docs/mcp/server-primitives.md`](../mcp/server-primitives.md), Resources).
5. `prompt ls <server>` and `prompt get <server> <name> [json-args]`: Draw has 7 argument-less prompts. Print the messages as text, with `--json` for raw.
6. `complete <server> (--prompt <name> | --resource <template>) <arg> <prefix>`: gate it on the `completions` capability and fail clearly when it is absent (Draw: absent, `Method not found`).
7. Log level (both revisions, sent differently): gate it on the `logging` capability. Draw does not advertise it, so say so rather than sending anything. On 2025-11-25 servers send `logging/setLevel`; on 2026-07-28 servers there is no `setLevel`, the level rides on each request as `_meta["io.modelcontextprotocol/logLevel"]`, so it is a `--log-level` flag on any command rather than a `log` verb ([`docs/mcp/server-primitives.md`](../mcp/server-primitives.md), "Logging (deprecated)"; [`docs/mcp/cli-gap-analysis.md`](../mcp/cli-gap-analysis.md)).
8. `ping <server>` (2025-11-25 only): works on both routes (Draw 100 ms, soul 10 ms). Print the round-trip time. 2026-07-28 removes `ping`; there, time a `server/discover` instead, as [`docs/mcp/cli-gap-analysis.md`](../mcp/cli-gap-analysis.md) proposes.
9. `info <server>` should print the advertised capabilities and counts (tools/resources/templates/prompts), including `experimental` keys such as `claude/channel`.
10. In `call`: honour `isError` (bug 1), render non-text blocks (bug 2), and offer `--json` so the raw `CallToolResult` (including `structuredContent` and `_meta`) is available.
11. Help text should list the new verbs. Today `mcp-cli resources draw` fails as "Ambiguous command ... did you mean to call a tool".

## Draw feedback filed

- `43b980df-d6eb-4533-bcda-70f9fb3c8d42`: no way to attach a long URL (OAuth approve link) to a board element (140-character cap).
- `da34c123-fc35-4015-80a6-795482ad57b5`: schema drift on the metamcp route (`read` lacks `board`/`agent`/`boards`, yet accepts them).
- `5cf1d19b-d5d8-4097-8981-bb0751e307a6`: the service identity in the private-board refusal is an opaque hash, and the refusal suggests forking the board. Soul route takes 13 s per call.
- `ed6144c5-cc7b-4005-97e2-0da6c54eb224`: the library catalog and taste lines are appended to every new session's first result (every CLI call). `open` requires an avatar but `draw` does not.
- `ad269d23-0254-4b32-bb04-d70d9dea9866`: reading the inbox resource acks Sends. `open` puts an hour-long sign-in link in the result text. There is no `completions` for board names.
- `3d51ba02-90e3-415a-bb65-84d21b6790d7`: Cloudflare Access login needs a loopback browser on the same machine. Suggests a device-code flow.

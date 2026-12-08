# CLI gap analysis: mcp-cli today vs a docker-style `mcp`

For each MCP primitive: what mcp-cli exposes now, the proposed docker-style command, and what is
hard for a short-lived process. Spec: revision `2026-07-28` (see [overview.md](overview.md)).

**Sources**: `src/index.ts` usage text and `src/commands/*` at commit `1f61c83`;
[sdk-mapping.md](sdk-mapping.md); spec pages cited in the other files of this directory.

## Today (mcp-cli 0.6.0)

```text
mcp-cli [-d]                          list servers + tools
mcp-cli info <server> [tool]          server details / tool schema
mcp-cli grep <glob>                   search tool names
mcp-cli call <server> <tool> [json]   tools/call (stdin JSON when no args)
mcp-cli skills [server]               skills/list
mcp-cli skill <server> <ref> [file]   verified skill file read
mcp-cli read <server> <uri>           resources/read (unverified)
mcp-cli auth login|logout|status <server>
```

Protocol posture: legacy era only (`initialize`, 2025-11-25), no client capabilities declared,
daemon per server (`MCP_NO_DAEMON=1` disables).

## Command shape

Docker-style: `mcp <object> <verb> [args]`, with short aliases. Every command takes the server
first (or `server/name` slash form, which mcp-cli already accepts). Shared flags:

| Flag                                  | Meaning                                                                                 |
| ------------------------------------- | --------------------------------------------------------------------------------------- |
| `--json` / `-o json\|yaml\|table`     | Raw result vs human table (`ls` defaults to table)                                      |
| `-q`                                  | Names/URIs only, one per line (pipe-friendly, like `docker ps -q`)                      |
| `--no-trunc`                          | Full descriptions                                                                       |
| `--meta k=v`, `--traceparent`         | Extra `_meta`                                                                           |
| `--log-level <lvl>`                   | Per-request `io.modelcontextprotocol/logLevel`; print `notifications/message` to stderr |
| `--progress`                          | Send `progressToken`; render `notifications/progress` on stderr                         |
| `--timeout`                           | Per-request timeout; cancel on expiry                                                   |
| `--no-cache` / `--refresh`            | `cacheMode: 'bypass'` / `'refresh'`                                                     |
| `--protocol auto\|legacy\|2026-07-28` | Era selection (override config)                                                         |

## Per primitive

### Server / connection

| Need           | Today                         | Proposed                                    | Notes                                                                                        |
| -------------- | ----------------------------- | ------------------------------------------- | -------------------------------------------------------------------------------------------- |
| List servers   | `mcp-cli` (lists all + tools) | `mcp server ls` (`mcp ls`)                  | Config-only by default; `--status` to connect                                                |
| Server details | `info <server>`               | `mcp server inspect <s>`                    | Print era, negotiated version, `serverInfo`, capabilities, extensions, instructions, `ttlMs` |
| Discovery      | —                             | `mcp server discover <s>`                   | `server/discover` raw result; legacy: synthesize from `initialize`                           |
| Liveness       | —                             | `mcp ping <s>`                              | Legacy `ping`; modern has no ping, use `server/discover` (bypass cache) and report latency   |
| Auth           | `auth login\|logout\|status`  | `mcp auth login\|logout\|status <s>` (keep) | Add `mcp auth token <s>` for debugging? (security review first)                              |

### Tools

| Need    | Today                    | Proposed                                                | Notes                                                                                                                    |
| ------- | ------------------------ | ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| List    | `mcp-cli`, `info <s>`    | `mcp tool ls [s]`                                       | Show `title`, annotations as flags (`RO`, `DESTR`, `IDEMP`, `OPEN`)                                                      |
| Search  | `grep <glob>`            | `mcp tool ls --filter name=<glob>` (keep `grep` alias)  |                                                                                                                          |
| Inspect | `info <s> <tool>`        | `mcp tool inspect <s> <tool>`                           | Include `outputSchema`, `annotations`, `icons`, `_meta`, `x-mcp-header` params. Today `ToolInfo` drops all of these      |
| Call    | `call <s> <tool> [json]` | `mcp tool call <s> <tool> [json\|-]` (`mcp call` alias) | Add `--arg k=v`, print `structuredContent` with `--json`, exit non-zero on `isError`, `--confirm` when `destructiveHint` |

### Resources

| Need               | Today            | Proposed                                          | Notes                                                                                                        |
| ------------------ | ---------------- | ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| List               | —                | `mcp resource ls <s>`                             | `resources/list`; columns URI, name, mimeType, size                                                          |
| Inspect            | —                | `mcp resource inspect <s> <uri>`                  | Metadata from the listing (title, annotations, icons); not a read                                            |
| Read               | `read <s> <uri>` | `mcp resource cat <s> <uri>` (keep `read`)        | Text to stdout; blob decoded to stdout or `-o file`; multiple contents separated                             |
| Templates          | —                | `mcp resource template ls <s>`                    | `resources/templates/list`                                                                                   |
| Read from template | —                | `mcp resource cat <s> --template <tpl> var=val …` | Client-side RFC 6570 expansion                                                                               |
| Watch              | —                | `mcp resource watch <s> <uri…>`                   | Foreground `subscriptions/listen {resourceSubscriptions}`; prints updates (optionally re-reads) until Ctrl-C |

### Prompts

| Need    | Today | Proposed                            | Notes                                                                                                     |
| ------- | ----- | ----------------------------------- | --------------------------------------------------------------------------------------------------------- |
| List    | —     | `mcp prompt ls <s>`                 | Name, title, argument names (`*` = required)                                                              |
| Inspect | —     | `mcp prompt inspect <s> <name>`     | Arguments with descriptions                                                                               |
| Get     | —     | `mcp prompt get <s> <name> [k=v …]` | Arguments are strings; prompt interactively for missing required args on a TTY; `--json` for raw messages |

### Completion

| Need              | Today | Proposed                                                    | Notes                                                                                  |
| ----------------- | ----- | ----------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| Prompt argument   | —     | `mcp complete <s> prompt <name> <arg> [prefix] [--ctx k=v]` | `completion/complete` with `ref/prompt`                                                |
| Template variable | —     | `mcp complete <s> resource <uriTemplate> <var> [prefix]`    | `ref/resource`                                                                         |
| Shell completion  | —     | `mcp completion bash\|zsh\|fish`                            | Generated scripts can call `mcp complete` for live values (needs the daemon for speed) |

### Logging (deprecated)

| Need      | Today | Proposed                           | Notes                                                                                                                                                                |
| --------- | ----- | ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Set level | —     | `--log-level <lvl>` on any command | Modern: per-request `_meta`. Legacy: `logging/setLevel` before the call. A persistent `mcp log level` only makes sense against a legacy daemon session               |
| Tail      | —     | `mcp log tail <s>`                 | Legacy only (session-wide messages via the daemon). Modern servers send logs only inside a request, so there is nothing to tail. Low priority: feature is deprecated |

### Subscriptions / events

| Need        | Today | Proposed                                              | Notes                                                                                                                                                |
| ----------- | ----- | ----------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| Watch lists | —     | `mcp events <s> [--tools --prompts --resources]`      | Like `docker events`: foreground `subscriptions/listen`, one JSON line per notification. Legacy: listen for unsolicited notifications on the session |
| Background  | —     | `mcp events <s> --daemon` / daemon cache invalidation | Daemon keeps the listen open and evicts its cache on `list_changed`                                                                                  |

### Client features

| Need        | Today | Proposed                                                                                       | Notes                                                                  |
| ----------- | ----- | ---------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| Elicitation | —     | Interactive by default on a TTY; `--input id=<json>`; `--no-input` (do not declare capability) | Form: per-field prompts. URL: show full URL, ask consent, open browser |
| Roots       | —     | `--root <dir>` (repeatable), `mcp roots ls <s>` (show what would be sent)                      | Deprecated; declare only when given                                    |
| Sampling    | —     | `--sampling-cmd <exe>` (opt-in)                                                                | Deprecated; human approval required                                    |

### Extensions

| Need        | Today             | Proposed                                                                                            | Notes                                                                                                 |
| ----------- | ----------------- | --------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Skills      | `skills`, `skill` | `mcp skill ls [s]`, `mcp skill cat <s> <ref> [file]`, `mcp skill tree <s> <ref>`                    | `tree` = `resources/directory/read` (needs `directoryRead`)                                           |
| Tasks       | —                 | `mcp task get\|update\|cancel <s> <taskId>`, `mcp task wait <s> <taskId>`; `mcp tool call --detach` | Declare the extension; on `resultType: "task"` print the `taskId` and exit (detach) or poll (default) |
| Raw request | —                 | `mcp rpc <s> <method> [params-json]`                                                                | Escape hatch for any method, incl. extensions (`client.request`)                                      |

## Hard for a short-lived process

| Feature                                                     | Why                                                                                                             | Approach                                                                                                           |
| ----------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| Era probe cost                                              | `'auto'` adds a `server/discover` round trip; on stdio the SDK spawns a **second** server process for the probe | Persist the verdict per server config (spec allows it) and pass `connect({prior})`; or let the daemon hold the era |
| `subscriptions/listen`, `resources/updated`, `list_changed` | Need a long-lived stream                                                                                        | Foreground `watch`/`events` commands; background via the daemon                                                    |
| Legacy unsolicited notifications                            | Arrive any time on the session                                                                                  | Daemon only                                                                                                        |
| Legacy server→client requests (elicitation/sampling/roots)  | Arrive mid-call; daemon has no TTY                                                                              | Daemon forwards to the attached CLI over the socket, or declines (`cancel`) when none is attached                  |
| Modern MRTR elicitation                                     | Fine one-shot: the ask arrives in the command's own response                                                    | Prompt, retry with `inputResponses`; cap rounds (SDK default 10)                                                   |
| URL-mode elicitation                                        | Completion happens out of band                                                                                  | Print URL, wait for Enter, retry; or `--retry` later (requestState is per process unless saved)                    |
| Response cache (`ttlMs`)                                    | In-memory cache dies with the process                                                                           | Daemon cache, or a disk `ResponseCacheStore` keyed by server identity + scope (never share `private`)              |
| Tasks                                                       | None: `taskId` is a durable handle                                                                              | Works one-shot; ideal fit                                                                                          |
| Logging (modern)                                            | Logs only on the request's own stream                                                                           | Print to stderr during the command                                                                                 |
| Cancellation on Ctrl-C                                      | Must reach the server                                                                                           | `AbortSignal`: closes the HTTP stream or sends `notifications/cancelled` on stdio                                  |
| Daemon protocol                                             | Socket only knows 9 message types                                                                               | Add a generic `request {method, params, options}` passthrough plus a `stream` type for listen                      |

## Top gaps (priority order)

1. **Modern-era servers unsupported.** Legacy-only `versionNegotiation`; a 2026-07-28-only server
   fails to connect. Fix: `'auto'` with a persisted era verdict (`connect({prior})`).
2. **No resources surface beyond raw read**: no `resources/list`, no `resources/templates/list`, no
   template expansion.
3. **No prompts surface**: neither `prompts/list` nor `prompts/get`.
4. **No elicitation**: capability not declared, so servers needing user input fail or degrade
   (`-32021`); no TTY prompt, no URL consent flow.
5. **Tool metadata dropped**: `ToolInfo` keeps only name/description/inputSchema; `title`,
   `outputSchema`, `annotations`, `icons`, `_meta` are invisible; `structuredContent` and
   `isError` are not surfaced as exit codes or JSON.
6. **No `completion/complete`** for prompt args or template variables (and no shell completion).
7. **No subscriptions/watch**: neither `subscriptions/listen` nor legacy
   `resources/subscribe`; daemon cache never invalidates on `list_changed`.
8. **No tasks extension**: cannot detach long tool calls or poll `taskId`s.
9. **No server introspection**: no `server/discover`, no capability/extension/version display, no
   `ping`.
10. **No raw RPC escape hatch / `_meta` control**: no `mcp rpc`, no `--meta`, `--progress`,
    `--log-level`, or trace-context flags; daemon socket cannot pass arbitrary methods.

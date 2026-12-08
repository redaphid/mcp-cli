# Utilities and cross-cutting features (2026-07-28)

MRTR, subscriptions, cancellation, progress, pagination, caching, `_meta`, icons, ping (removed),
tasks and other extensions.

**Sources** (revision `2026-07-28`, spec repo commit `1df64b2`):

- <https://modelcontextprotocol.io/specification/2026-07-28/basic/patterns/mrtr>
- <https://modelcontextprotocol.io/specification/2026-07-28/basic/patterns/subscriptions>
- <https://modelcontextprotocol.io/specification/2026-07-28/basic/patterns/cancellation>
- <https://modelcontextprotocol.io/specification/2026-07-28/basic/patterns/progress>
- <https://modelcontextprotocol.io/specification/2026-07-28/server/utilities/pagination>
- <https://modelcontextprotocol.io/specification/2026-07-28/server/utilities/caching>
- <https://modelcontextprotocol.io/specification/2026-07-28/basic> (`_meta`, icons, errors)
- <https://modelcontextprotocol.io/extensions/overview>, `/extensions/tasks/overview`,
  `/extensions/skills/overview`; `modelcontextprotocol/ext-tasks` `schema/2026-07-28/schema.ts`

## Message patterns

The core defines three. Servers MUST NOT initiate requests; clients never send responses.

| Pattern            | Shape                                                             |
| ------------------ | ----------------------------------------------------------------- |
| Request / response | Request → (request-scoped notifications) → result or error        |
| Multi round-trip   | Request → `input_required` → retry with `inputResponses` → result |
| Subscribe / notify | `subscriptions/listen` → ack → tagged notifications until closed  |

## Multi Round-Trip Requests (MRTR)

Allowed only on `tools/call`, `prompts/get`, `resources/read` (SEP-2322).

```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "result": {
    "resultType": "input_required",
    "inputRequests": {
      "github_login": {
        "method": "elicitation/create",
        "params": {
          "mode": "form",
          "message": "Please provide your GitHub username",
          "requestedSchema": {
            "type": "object",
            "properties": { "name": { "type": "string" } },
            "required": ["name"]
          }
        }
      }
    },
    "requestState": "AEAD-protected blob"
  }
}
```

Retry (new id, same params plus answers):

```json
{
  "jsonrpc": "2.0",
  "id": 2,
  "method": "tools/call",
  "params": {
    "name": "get_weather",
    "arguments": { "location": "New York" },
    "inputResponses": { "github_login": { "action": "accept", "content": { "name": "octocat" } } },
    "requestState": "AEAD-protected blob"
  }
}
```

Client rules:

- With `inputRequests`, fulfil every key before retrying (`inputResponses` uses the same keys).
  Without it, MAY retry immediately (server just wants `requestState` back).
- Echo `requestState` byte-exact; never parse or modify it; omit it if the server sent none.
- Use a new JSON-RPC id for each retry.
- Never reuse `inputRequests`/`requestState` on a different, parallel request.
- The server may answer the retry with another `input_required` (loop; cap the rounds).
- `inputRequests` values are only `elicitation/create`, `sampling/createMessage`, `roots/list`.
- Retries with `inputResponses`/`requestState` MUST NOT be cached.

## Subscriptions: `subscriptions/listen`

Replaces `resources/subscribe`, `resources/unsubscribe` and the HTTP GET stream.

```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "method": "subscriptions/listen",
  "params": {
    "_meta": { "...": "required envelope" },
    "notifications": {
      "toolsListChanged": true,
      "promptsListChanged": true,
      "resourcesListChanged": true,
      "resourceSubscriptions": ["file:///project/config.json"]
    }
  }
}
```

| Step       | Message                                                                                                                                                                                                                                     |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Ack        | First message: `notifications/subscriptions/acknowledged {notifications: <honored subset>}`; check it against what you asked for                                                                                                            |
| Delivery   | `notifications/{tools,prompts,resources}/list_changed`, `notifications/resources/updated {uri}`; all carry `_meta["io.modelcontextprotocol/subscriptionId"]` = the listen request's JSON-RPC id                                             |
| Client end | HTTP: close the SSE stream. stdio: `notifications/cancelled {requestId: <listen id>}`                                                                                                                                                       |
| Server end | Graceful: a `subscriptions/listen` result `{resultType: "complete", _meta: {subscriptionId}}`. Also `notifications/cancelled` referencing the listen id (see inconsistency in [overview.md](overview.md#unconfirmed--spec-inconsistencies)) |
| Abrupt end | Transport drop with no response; client MAY reconnect and re-listen                                                                                                                                                                         |

- Several concurrent subscriptions are allowed; demultiplex by `subscriptionId`.
- The server MUST NOT send types the client did not request.
- Request-scoped notifications (`progress`, `message`) never appear on the listen stream.
- On HTTP, servers SHOULD send SSE comment keep-alives (`:\r\n`); clients must ignore them.
- On stdio, re-send `subscriptions/listen` after any restart; servers keep no subscription state.
- Extensions add filter keys (Tasks: `taskIds`; see below).

A one-shot CLI process can run `listen` in the foreground (stream to stdout until Ctrl-C). Keeping
subscriptions alive in the background needs the daemon.

## Cancellation

`notifications/cancelled {requestId, reason?}`.

| Transport       | How the client cancels                                                               |
| --------------- | ------------------------------------------------------------------------------------ |
| Streamable HTTP | Close the request's SSE response stream (MUST be treated as cancel); no notification |
| stdio           | MUST send `notifications/cancelled`                                                  |

Servers SHOULD stop work and send nothing more for it; MAY ignore unknown or finished ids.
Clients ignore late responses. Implementations SHOULD time out every request and then cancel it;
MAY reset the timeout on progress but SHOULD enforce a maximum. A server only sends
`notifications/cancelled` to end a listen stream.

## Progress

Opt in with `_meta.progressToken` (string or integer, unique among active requests).

```json
{
  "jsonrpc": "2.0",
  "method": "notifications/progress",
  "params": {
    "progressToken": "abc123",
    "progress": 50,
    "total": 100,
    "message": "Reticulating splines..."
  }
}
```

`progress` MUST increase; `total` optional; both may be floats. Sent only while the request is in
flight, on its response stream.

## Pagination

Opaque cursors on `tools/list`, `prompts/list`, `resources/list`, `resources/templates/list`
(and extension lists like `skills/list`).

- Response has `nextCursor` when more exists; request with `params.cursor`.
- Page size is server-chosen. Missing `nextCursor` = end. An empty-string cursor is a valid cursor.
- Never parse cursors. Invalid cursor → `-32602`.

## Caching: `ttlMs`, `cacheScope`

Required on complete results of `server/discover`, `tools/list`, `prompts/list`,
`resources/list`, `resources/templates/list`, `resources/read` (SEP-2549).

| Field        | Semantics                                                                                                                   |
| ------------ | --------------------------------------------------------------------------------------------------------------------------- |
| `ttlMs`      | Like `max-age`. `0` = stale now. Absent (old server) → treat as `0`. Negative → `0`. Fresh while `now < t_received + ttlMs` |
| `cacheScope` | `"public"`: shareable across users/tokens. `"private"`: only within the same authorization context                          |

- Cache key = method + result-affecting params (`uri`, `cursor`).
- Each page is cached on its own clock; invalid cursor → drop all pages.
- A matching notification (`list_changed`, `resources/updated`) invalidates immediately.
- TTL is not a polling interval; if you poll, use jitter and backoff.
- Stale entries MAY be served when refetch fails.

For a CLI with a daemon this is a natural on-disk/in-memory cache for `ls` commands.

## `_meta`

Key format: optional prefix (dot-separated labels + `/`, reverse DNS) plus a name. Prefixes whose
second label is `modelcontextprotocol` or `mcp` are reserved (`io.modelcontextprotocol/`,
`dev.mcp/`). Reserved keys:

| Key                                          | Where                           |
| -------------------------------------------- | ------------------------------- |
| `progressToken`                              | request                         |
| `io.modelcontextprotocol/protocolVersion`    | request (required)              |
| `io.modelcontextprotocol/clientCapabilities` | request (required)              |
| `io.modelcontextprotocol/clientInfo`         | request                         |
| `io.modelcontextprotocol/logLevel`           | request (deprecated)            |
| `io.modelcontextprotocol/serverInfo`         | result                          |
| `io.modelcontextprotocol/subscriptionId`     | listen notifications and result |
| `traceparent`, `tracestate`, `baggage`       | any (W3C formats)               |

A CLI should let users add trace context (`--traceparent`) and arbitrary `_meta` (`--meta k=v`).

## Icons

`icons?: Icon[]` on `Implementation`, `Tool`, `Prompt`, `Resource`, `ResourceTemplate`.
`Icon = {src, mimeType?, sizes?: string[], theme?: "light" | "dark"}`; `src` is `https:` or
`data:`.

Clients that render icons MUST support PNG and JPEG, SHOULD support SVG and WebP, MUST reject other
schemes (`javascript:`, `file:`, …) and cross-origin redirects, fetch without credentials, and
sniff content by magic bytes. A terminal CLI can print `src` in `inspect` output and skip fetching.

## JSON Schema rules

Default dialect 2020-12 when `$schema` is absent; implementations MUST support 2020-12. MUST NOT
auto-dereference network `$ref` (opt-in only, with allowlist, timeouts, private-IP rejection).
SHOULD bound composition depth/size.

## Ping (removed)

`ping` is removed in 2026-07-28. Liveness check options for a modern server: `server/discover`
(cheap, cacheable). Legacy servers still answer `ping` (`{}` result).

## Extensions

Negotiated through `capabilities.extensions` (client: per request; server: `server/discover`).
Identifiers use `_meta` key rules with a mandatory prefix. Stages: Experimental → Beta → Stable (or
promoted to core).

| Extension                                                                         | Stage        | Methods / surface                                                                                             |
| --------------------------------------------------------------------------------- | ------------ | ------------------------------------------------------------------------------------------------------------- |
| Tasks `io.modelcontextprotocol/tasks`                                             | Beta → Core  | `CreateTaskResult` (`resultType: "task"`), `tasks/get`, `tasks/update`, `tasks/cancel`, `notifications/tasks` |
| Skills `io.modelcontextprotocol/skills` (SEP-2640, Final)                         | Beta         | `skills/list`, `skills/get`, `resources/directory/read`; files via `resources/read`                           |
| MCP Apps `io.modelcontextprotocol/ui`                                             | Stable       | UI resources (`text/html;profile=mcp-app`)                                                                    |
| OAuth client credentials, Enterprise-Managed Auth                                 | Stable       | Auth flows                                                                                                    |
| Server Cards (SEP-2127)                                                           | Beta         | HTTP discovery of server metadata before connecting                                                           |
| Events `io.modelcontextprotocol/events`                                           | Beta         | `events/list`, `events/poll`, `events/stream`, `events/subscribe`                                             |
| Experimental: interceptors, variants, tool-annotations, file-uploads, filesystems | Experimental | —                                                                                                             |

### Tasks (`io.modelcontextprotocol/tasks`)

Replaces 2025-11-25 core tasks (SEP-2663). Client declares
`clientCapabilities.extensions["io.modelcontextprotocol/tasks"] = {}`; the server may then answer a
supported request (e.g. `tools/call`) with a task handle instead of the result. No per-request
opt-in.

| Method / type         | Params → result                                                                                                        |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `CreateTaskResult`    | `{resultType: "task", taskId, status, statusMessage?, createdAt, lastUpdatedAt, ttlMs: number\|null, pollIntervalMs?}` |
| `tasks/get`           | `{taskId}` → task; `input_required` adds `inputRequests`; `completed` adds `result`; `failed` adds `error`             |
| `tasks/update`        | `{taskId, inputResponses}` → ack                                                                                       |
| `tasks/cancel`        | `{taskId}` → ack (cooperative)                                                                                         |
| `notifications/tasks` | Full task state, via `subscriptions/listen` with `taskIds` filter                                                      |

Statuses: `working`, `input_required`, `completed`, `failed`, `cancelled` (last three terminal).
Removed vs 2025-11-25: `tasks/result` (blocking) and `tasks/list`. Field-level shapes are from the
ext-tasks schema; the request/response `_meta` details there were not re-verified line by line.

Tasks fit a CLI well: `taskId` is a durable handle a later process can poll
(`mcp task get <id>`), so no daemon is required.

### Skills (`io.modelcontextprotocol/skills`)

Server declares `resources` plus `extensions["io.modelcontextprotocol/skills"] = {directoryRead?}`.

| Method                     | Params           | Result                                                                                                                      |
| -------------------------- | ---------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `skills/list`              | `{cursor?}`      | `{skills: [{uri, frontmatter, resources: [{uri, digest: "sha256:…", size}] \| "dynamic"}], nextCursor?, ttlMs, cacheScope}` |
| `skills/get`               | `{uri}`          | One skill entry (+ cache fields)                                                                                            |
| `resources/directory/read` | `{uri, cursor?}` | Children of a skill directory; only if `directoryRead`                                                                      |
| `resources/read`           | `{uri}`          | Skill file contents; host verifies size and digest                                                                          |

Hosts MUST NOT pre-fetch files, MUST key skills by server identity + URI, and MUST NOT treat a
`skill://` URI alone as proof of a skill. mcp-cli already implements this through the SDK's
`SkillsClient` (see [sdk-mapping.md](sdk-mapping.md)).

# MCP overview: revision 2026-07-28

Reference for client implementers. Covers the revision, the request model that replaced the
`initialize` lifecycle, transports, auth, and what changed since `2025-11-25`.

**Sources** (read 2026-12-07):

- Spec site, `latest` resolves to this revision:
  <https://modelcontextprotocol.io/specification/latest> →
  <https://modelcontextprotocol.io/specification/2026-07-28>
- Spec repo `modelcontextprotocol/modelcontextprotocol` at commit `1df64b2` (2026-12-06):
  `docs/specification/2026-07-28/`, `schema/2026-07-28/schema.ts` (`LATEST_PROTOCOL_VERSION =
  "2026-07-28"`). `docs/docs.json` labels it "Version 2026-07-28 (latest)". A `draft/` revision
  also exists and is not covered here.
- Changelog: <https://modelcontextprotocol.io/specification/2026-07-28/changelog>

## Revision

| Item                      | Value                                                                                                                                   |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| Latest published revision | `2026-07-28`                                                                                                                            |
| Previous revision         | `2025-11-25`                                                                                                                            |
| Era terms (spec)          | **Modern** = 2026-07-28+, per-request `_meta`. **Legacy** = 2025-11-25 and older, `initialize` handshake. **Dual-era** = supports both. |
| Wire format               | JSON-RPC 2.0, UTF-8                                                                                                                     |
| Source of truth           | `schema/2026-07-28/schema.ts`; `schema.json` is generated from it                                                                       |

## The big change: no lifecycle, no session

2026-07-28 makes MCP stateless. There is no `initialize` / `notifications/initialized`
handshake, no `ping`, no `Mcp-Session-Id`, and servers never send JSON-RPC requests.

- Every request carries its protocol version and the client capabilities in `params._meta`.
- A server must not infer anything (version, capabilities, identity) from earlier requests on the
  same connection or process. A stdio process is not a session.
- Cross-call state uses explicit handles passed as ordinary tool arguments (see
  [server-primitives.md](server-primitives.md#stateful-tools)).
- Server-to-client asks (elicitation, sampling, roots) ride inside results as
  [Multi Round-Trip Requests](utilities.md#multi-round-trip-requests-mrtr).
- Change notifications need an explicit long-lived `subscriptions/listen` request.

### Per-request `_meta` (client → server)

| Key                                          | Type                 | Required | Notes                                                          |
| -------------------------------------------- | -------------------- | -------- | -------------------------------------------------------------- |
| `io.modelcontextprotocol/protocolVersion`    | `string`             | yes      | e.g. `"2026-07-28"`; on HTTP must equal `MCP-Protocol-Version` |
| `io.modelcontextprotocol/clientCapabilities` | `ClientCapabilities` | yes      | `{}` = no optional capabilities                                |
| `io.modelcontextprotocol/clientInfo`         | `Implementation`     | SHOULD   | `{name, version, title?, description?, websiteUrl?, icons?}`   |
| `io.modelcontextprotocol/logLevel`           | `LoggingLevel`       | no       | Deprecated. Opts this one request into `notifications/message` |
| `progressToken`                              | `string \| number`   | no       | Opts into `notifications/progress`                             |
| `traceparent`, `tracestate`, `baggage`       | W3C strings          | no       | OpenTelemetry propagation (SEP-414)                            |

A request missing a required key is malformed: `-32602`, and HTTP `400`.

Result `_meta` SHOULD carry `io.modelcontextprotocol/serverInfo` (`Implementation`). Both
`clientInfo` and `serverInfo` are self-reported: display and debug only, never security.

```json
{
  "jsonrpc": "2.0",
  "id": 2,
  "method": "tools/call",
  "params": {
    "name": "get_weather",
    "arguments": { "location": "New York" },
    "_meta": {
      "io.modelcontextprotocol/protocolVersion": "2026-07-28",
      "io.modelcontextprotocol/clientInfo": { "name": "mcp", "version": "1.0.0" },
      "io.modelcontextprotocol/clientCapabilities": {}
    }
  }
}
```

### Results carry `resultType`

Every result has a required `resultType`:

| Value              | Meaning                                                                                            |
| ------------------ | -------------------------------------------------------------------------------------------------- |
| `"complete"`       | Final result                                                                                       |
| `"input_required"` | MRTR interim result (`InputRequiredResult`); only on `tools/call`, `prompts/get`, `resources/read` |
| `"task"`           | Only with the Tasks extension (`CreateTaskResult`)                                                 |

Clients MUST treat a missing `resultType` (legacy server) as `"complete"`, and MUST treat an
unrecognized value as invalid.

### Error codes

| Code     | Name                                       | When                                                                                                   |
| -------- | ------------------------------------------ | ------------------------------------------------------------------------------------------------------ |
| `-32700` | Parse error                                | JSON-RPC                                                                                               |
| `-32600` | Invalid request                            | JSON-RPC                                                                                               |
| `-32601` | Method not found                           | JSON-RPC; on HTTP sent with `404`                                                                      |
| `-32602` | Invalid params                             | Also: missing required `_meta`, resource not found (was `-32002`), invalid cursor, unknown tool/prompt |
| `-32603` | Internal error                             | JSON-RPC                                                                                               |
| `-32020` | `HeaderMismatch`                           | HTTP headers missing or differ from body; HTTP `400`                                                   |
| `-32021` | `MissingRequiredClientCapability`          | `data.requiredCapabilities`; HTTP `400`                                                                |
| `-32022` | `UnsupportedProtocolVersion`               | `data: {supported: string[], requested: string}`; HTTP `400`                                           |
| `-32002` | (legacy) resource not found                | Clients SHOULD still accept it from older servers                                                      |
| `-32042` | (2025-11-25 only) URL elicitation required | Reserved, not emitted in 2026-07-28                                                                    |

Range policy: `-32000..-32019` legacy/implementation-defined (do not assign meaning);
`-32020..-32099` reserved for the spec. Application codes go outside `-32768..-32000`.

## Version negotiation

No handshake. The client picks a version per request:

1. Send any request with your preferred version in `_meta` (and the HTTP header).
2. If the server does not support it, it answers `-32022` with `data.supported`.
3. Pick a mutual version from `supported` and retry, or report an error.

```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "error": {
    "code": -32022,
    "message": "Unsupported protocol version",
    "data": { "supported": ["2026-07-28", "2025-11-25"], "requested": "1900-01-01" }
  }
}
```

### `server/discover`

Servers MUST implement it; clients MAY call it. It returns versions, capabilities, identity,
instructions, and cache hints. It replaces what `initialize` returned.

```json
{
  "resultType": "complete",
  "supportedVersions": ["2026-07-28"],
  "capabilities": { "tools": {}, "resources": {} },
  "instructions": "This server provides weather and resource utilities.",
  "_meta": {
    "io.modelcontextprotocol/serverInfo": { "name": "ExampleServer", "version": "1.0.0" }
  },
  "ttlMs": 3600000,
  "cacheScope": "public"
}
```

### Talking to legacy servers (dual-era clients)

| Transport       | Detection                                                                                                                                                                                                                                                                                   |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| stdio           | Send `server/discover` first. `DiscoverResult` → modern. Recognized modern error (e.g. `-32022`) → modern, retry with a supported version, do **not** fall back. Any other error or timeout → legacy: run `initialize`. Never key the fallback on one error code.                           |
| Streamable HTTP | Send a modern request. On `400`, inspect the body: recognized modern JSON-RPC error → modern. Empty or unrecognized body → fall back to `initialize`. `400`/`404`/`405` with a non-modern body may further mean the deprecated HTTP+SSE transport (open `GET`, expect an `endpoint` event). |

Cache the era per server process (stdio) or origin (HTTP); clients MAY persist it across restarts
and re-probe when the cached verdict fails. A modern-only client SHOULD still probe on stdio,
because some legacy servers process `tools/call` without `initialize`.

| Client \ Server | Modern | Legacy                            | Dual-era |
| --------------- | ------ | --------------------------------- | -------- |
| Modern          | works  | fails (probe gives a clean error) | works    |
| Dual-era        | works  | works (fallback to `initialize`)  | works    |
| Legacy          | fails  | works                             | works    |

### Legacy lifecycle (2025-11-25, for dual-era clients)

`initialize` request `{protocolVersion, capabilities, clientInfo}` → result
`{protocolVersion, capabilities, serverInfo, instructions?}` → client sends
`notifications/initialized`. Capabilities are fixed for the session. `ping` works either way.
Source: <https://modelcontextprotocol.io/specification/2025-11-25/basic/lifecycle>.

## Capabilities

Clients declare per request (`_meta`). Servers declare in `server/discover` (or `initialize` on
legacy).

| Server capability                       | Gates                                                                                                                                                 |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tools: {listChanged?}`                 | `tools/list`, `tools/call`; `toolsListChanged` on listen                                                                                              |
| `resources: {subscribe?, listChanged?}` | `resources/list`, `resources/templates/list`, `resources/read`; `resourceSubscriptions` needs `subscribe`; `resourcesListChanged` needs `listChanged` |
| `prompts: {listChanged?}`               | `prompts/list`, `prompts/get`; `promptsListChanged`                                                                                                   |
| `completions: {}`                       | `completion/complete`                                                                                                                                 |
| `logging: {}`                           | `notifications/message` (deprecated)                                                                                                                  |
| `extensions: {<id>: {...}}`             | Extension methods, e.g. `io.modelcontextprotocol/tasks`, `io.modelcontextprotocol/skills`                                                             |
| `experimental: {...}`                   | Non-standard                                                                                                                                          |

| Client capability              | Lets the server put in `inputRequests`                                   |
| ------------------------------ | ------------------------------------------------------------------------ |
| `elicitation: {form?, url?}`   | `elicitation/create` (empty object = form only)                          |
| `sampling: {context?, tools?}` | `sampling/createMessage` (deprecated)                                    |
| `roots: {}`                    | `roots/list` (deprecated)                                                |
| `extensions: {<id>: {...}}`    | Extension behaviour, e.g. tasks, MCP Apps (`io.modelcontextprotocol/ui`) |

A server that needs an undeclared client capability returns `-32021`. If one side lacks an
extension, the other MUST fall back to core behaviour or reject.

## Transports

Two standard bindings. Message patterns are identical on both. Source:
<https://modelcontextprotocol.io/specification/2026-07-28/basic/transports>.

### stdio

- Client spawns the server; newline-delimited JSON-RPC on stdin/stdout; no embedded newlines.
- Server stderr is free-form logging; the client MAY capture or ignore it, and SHOULD NOT treat it
  as an error signal.
- One shared channel: responses by `id`; request-scoped notifications (progress, message);
  subscription notifications tagged with `_meta["io.modelcontextprotocol/subscriptionId"]`.
- Server MUST NOT write requests to stdout. Client MUST NOT write responses.
- Cancel: client MUST send `notifications/cancelled {requestId, reason?}`.
- Shutdown: close server stdin → wait → SIGTERM → SIGKILL. Server SHOULD exit on stdin EOF.
- Crash: restart and retry; in-flight requests are lost; re-send `subscriptions/listen`.
- The same framing is recommended for custom byte-stream transports (Unix socket, TCP).

### Streamable HTTP

- One MCP endpoint, POST only. Each JSON-RPC request or notification is its own POST.
- Request headers: `Accept: application/json, text/event-stream`; `MCP-Protocol-Version`
  (must equal body `_meta`); `Mcp-Method` (all requests); `Mcp-Name` (`params.name` or
  `params.uri` for `tools/call`, `resources/read`, `prompts/get`); `Mcp-Param-{Name}` for tool
  arguments marked `x-mcp-header`; `Authorization: Bearer …` when using auth.
- Non-ASCII or edge-whitespace header values use `=?base64?{b64(utf8)}?=`.
- Response: `application/json` (one result) or `text/event-stream` (request-scoped notifications,
  then the final response). Clients MUST support both. Notification POST → `202 Accepted`.
- Cancel = close the SSE response stream. No `notifications/cancelled` over HTTP.
- No resumability (`Last-Event-ID` removed). A broken stream loses the request; re-issue it with a
  new id.
- No GET stream, no DELETE, no `Mcp-Session-Id`. Modern-only servers answer GET/DELETE with `405`
  and ignore `Mcp-Session-Id`.
- Unknown method: `404` + `-32601`. Unsupported version: `400` + `-32022`. Header mismatch: `400`
  - `-32020`.
- Clients MUST mirror `x-mcp-header` parameters and MUST drop tools whose `x-mcp-header` is
  invalid from `tools/list` (log a warning). On `-32020`, re-fetch `tools/list` and retry.

```http
POST /mcp HTTP/1.1
Content-Type: application/json
Accept: application/json, text/event-stream
MCP-Protocol-Version: 2026-07-28
Mcp-Method: tools/call
Mcp-Name: execute_sql
Mcp-Param-Region: us-west1
```

### HTTP+SSE (2024-11-05): deprecated

Deprecated since `2025-03-26`, now formally Deprecated under the lifecycle policy (SEP-2596). New
implementations SHOULD NOT adopt it. Earliest removal: three months after SEP-2596 is Final.
Clients that still support it: POST first; on `400`/`404`/`405` without a modern error body,
`GET` the URL and wait for an `endpoint` event.

## Sessions

None in 2026-07-28. The 2025 `Mcp-Session-Id` header, DELETE-to-terminate, the standalone GET
stream and SSE resumability are removed. Servers keep cross-call state behind explicit handles;
long-running work uses the Tasks extension handle (`taskId`).

## Authorization (HTTP only)

stdio servers SHOULD NOT use this; they take credentials from the environment. Source:
<https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization>.

OAuth 2.1. The MCP server is a resource server; the authorization server (AS) may be separate.
What a client MUST do:

1. **Find the AS.** Parse `WWW-Authenticate` on `401` and use its `resource_metadata` URL;
   otherwise try the RFC 9728 well-known Protected Resource Metadata URIs. Support both.
2. **Read AS metadata.** Try the RFC 8414 and OIDC discovery well-known endpoints (path-aware
   ordering for issuers with paths); validate per RFC 8414 §3.3 / OIDC §4.3.
3. **Get a client ID.** SHOULD-priority: pre-registered → Client ID Metadata Document (CIMD: an
   HTTPS URL that is the `client_id`, hosting `{client_id, client_name, redirect_uris}`; used when
   AS metadata has `client_id_metadata_document_supported`) → Dynamic Client Registration (RFC
   7591, now **deprecated**; must send `application_type`) → ask the user.
4. **Bind credentials to the issuer.** Key stored credentials by AS issuer; never reuse them with
   another AS; re-register when the AS changes (SEP-2352).
5. **Authorize** with PKCE (`S256`; refuse to proceed if AS metadata lacks
   `code_challenge_methods_supported`) and the RFC 8707 `resource` parameter (the canonical MCP server
   URI) in both the authorization and token requests, always.
6. **Validate `iss`** in the authorization response against the recorded issuer before redeeming
   the code (RFC 9207, SEP-2468); exact string compare. On mismatch, do not act on error fields.
7. **Use the token** in the `Authorization: Bearer` header on every request, never in the query
   string. Only send tokens issued by this server's AS.
8. **Scopes.** Use the scope in the `WWW-Authenticate` challenge; on `403 insufficient_scope`, run
   step-up authorization.
9. **Refresh tokens**: keep them confidential; do not assume they are issued.

Auth extensions (stable): OAuth client credentials (`io.modelcontextprotocol/oauth-client-credentials`,
machine-to-machine) and Enterprise-Managed Authorization.

## Changelog vs 2025-11-25

Source: <https://modelcontextprotocol.io/specification/2026-07-28/changelog>.

### Breaking

| #   | Change                                                                                                                             | SEP  |
| --- | ---------------------------------------------------------------------------------------------------------------------------------- | ---- |
| 1   | Sessions and `Mcp-Session-Id` removed; list results no longer vary per connection                                                  | 2567 |
| 2   | `initialize`/`notifications/initialized` removed; version + capabilities in every request `_meta`                                  | 2575 |
| 3   | `server/discover` added; servers MUST implement it                                                                                 | 2575 |
| 4   | HTTP GET stream and `resources/subscribe`/`unsubscribe` replaced by `subscriptions/listen`                                         | 2575 |
| 5   | `ping`, `logging/setLevel`, `notifications/roots/list_changed` removed; log level per request                                      | 2575 |
| 6   | Tasks moved out of core into extension `io.modelcontextprotocol/tasks`; `tasks/result` and `tasks/list` gone; `tasks/update` added | 2663 |
| 7   | Server→client requests replaced by MRTR (`InputRequiredResult` + retry with `inputResponses`)                                      | 2322 |
| 8   | Required `resultType` on every result                                                                                              | 2322 |
| 9   | SSE resumability (`Last-Event-ID`, event IDs) removed                                                                              | 2575 |

### Minor

- `extensions` field in client and server capabilities.
- OpenTelemetry `_meta` keys (`traceparent`, `tracestate`, `baggage`) (SEP-414).
- `tools/list` SHOULD be deterministic in order.
- Required HTTP headers `Mcp-Method`, `Mcp-Name`; `x-mcp-header` → `Mcp-Param-*` (SEP-2243).
- Required `ttlMs` + `cacheScope` on `server/discover`, `tools/list`, `prompts/list`,
  `resources/list`, `resources/templates/list`, `resources/read` (SEP-2549).
- Resource not found: `-32002` → `-32602` (SEP-2164).
- `iss` validation (SEP-2468); `application_type` in DCR (SEP-837); credentials bound to issuer
  (SEP-2352).
- `inputSchema`/`outputSchema` accept any JSON Schema 2020-12 keyword; `structuredContent` any JSON
  value; `$ref` network dereference forbidden by default (SEP-2106).
- `notifications/elicitation/complete` and URL-mode `elicitationId` removed.
- Error-code allocation policy; codes renumbered to `-32020`/`-32021`/`-32022`.

### Deprecated (still functional, earliest removal: first revision on or after 2027-07-28)

| Feature                                        | Migration                                                |
| ---------------------------------------------- | -------------------------------------------------------- |
| Roots                                          | Pass paths as tool args, resource URIs, or server config |
| Sampling                                       | Call LLM provider APIs directly                          |
| Logging                                        | stderr (stdio) or OpenTelemetry                          |
| Dynamic Client Registration                    | Client ID Metadata Documents                             |
| `includeContext: "thisServer" \| "allServers"` | Omit or `"none"`                                         |
| HTTP+SSE transport                             | Streamable HTTP                                          |

## Unconfirmed / spec inconsistencies

- **Server-side subscription teardown.** `basic/patterns/cancellation` says a server MUST send
  `notifications/cancelled` referencing the `subscriptions/listen` id when it tears the stream
  down. `basic/patterns/subscriptions` says it SHOULD send a successful `subscriptions/listen`
  result. Clients should handle both. The SDK handles both (see [sdk-mapping.md](sdk-mapping.md)).
- **Client notification POST headers** over Streamable HTTP are "not defined by this revision"
  (transport page note).

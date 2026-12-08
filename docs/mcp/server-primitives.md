# Server primitives (2026-07-28)

Tools, resources, prompts, completion and logging, as a client sees them. Request examples omit
the required `_meta` envelope (see [overview.md](overview.md#per-request-_meta-client--server)).

**Sources** (revision `2026-07-28`, spec repo commit `1df64b2`):

- <https://modelcontextprotocol.io/specification/2026-07-28/server/tools>
- <https://modelcontextprotocol.io/specification/2026-07-28/server/resources>
- <https://modelcontextprotocol.io/specification/2026-07-28/server/prompts>
- <https://modelcontextprotocol.io/specification/2026-07-28/server/utilities/completion>
- <https://modelcontextprotocol.io/specification/2026-07-28/server/utilities/logging>
- `schema/2026-07-28/schema.ts` (types quoted below)

## Who controls what

| Primitive | Control model      | Typical client UI                       |
| --------- | ------------------ | --------------------------------------- |
| Tools     | Model-controlled   | LLM picks; human SHOULD be able to deny |
| Resources | Application-driven | Picker, tree, search, auto-include      |
| Prompts   | User-controlled    | Slash commands                          |

All three list results MAY vary by the authorization on the request, never by connection.

## Tools

Capability: `tools: { listChanged?: boolean }`.

| Method                             | Params                                               | Result                                            |
| ---------------------------------- | ---------------------------------------------------- | ------------------------------------------------- |
| `tools/list`                       | `{cursor?}`                                          | `{tools: Tool[], nextCursor?, ttlMs, cacheScope}` |
| `tools/call`                       | `{name, arguments?, inputResponses?, requestState?}` | `CallToolResult` or `InputRequiredResult`         |
| `notifications/tools/list_changed` | via `subscriptions/listen {toolsListChanged: true}`  | —                                                 |

Servers SHOULD return tools in a deterministic order (cacheable, better LLM prompt-cache hits).

### `Tool`

| Field          | Type                              | Notes                                                                                                                                     |
| -------------- | --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `name`         | string                            | SHOULD be 1-128 chars of `[A-Za-z0-9_.-]`, case-sensitive, unique per server                                                              |
| `title`        | string?                           | Display name. Precedence: `title` → `annotations.title` → `name`                                                                          |
| `description`  | string?                           | Hint to the model                                                                                                                         |
| `icons`        | `Icon[]`?                         | See [utilities.md](utilities.md#icons)                                                                                                    |
| `inputSchema`  | `{type: "object", $schema?, ...}` | Any JSON Schema 2020-12 keyword; default dialect 2020-12; MUST NOT be `null`. No params: `{"type":"object","additionalProperties":false}` |
| `outputSchema` | object?                           | Any JSON Schema; describes `structuredContent`                                                                                            |
| `annotations`  | `ToolAnnotations`?                | Untrusted unless the server is trusted                                                                                                    |
| `_meta`        | object?                           |                                                                                                                                           |

Not in 2026-07-28: the 2025-11-25 `execution.taskSupport` field (tasks moved to an extension).

### `ToolAnnotations`

| Field             | Default | Meaning                                                          |
| ----------------- | ------- | ---------------------------------------------------------------- |
| `title`           | —       | Display title                                                    |
| `readOnlyHint`    | `false` | Does not modify its environment                                  |
| `destructiveHint` | `true`  | May destroy (only meaningful when `readOnlyHint` is false)       |
| `idempotentHint`  | `false` | Repeat calls with same args have no extra effect (non-read-only) |
| `openWorldHint`   | `true`  | Talks to an open world (web search) vs closed (memory)           |

A CLI can use these for confirmation prompts (for example, confirm when `destructiveHint` and not
`readOnlyHint`), but must not treat them as a security boundary.

### `x-mcp-header`

A property in `inputSchema` may carry `"x-mcp-header": "Region"`. Over Streamable HTTP the client
MUST send `Mcp-Param-Region: <value>`. Constraints: non-empty RFC 9110 token; unique
case-insensitively; only `string`/`integer`/`boolean` (no `number`); integers within ±(2^53−1);
reachable from the root through `properties` only (no `items`, composition, conditionals, `$ref`).
An HTTP client MUST drop a tool with an invalid annotation from its `tools/list` view and SHOULD
warn. stdio clients MAY ignore the annotation. Do not put secrets in it.

### `CallToolResult`

```json
{
  "resultType": "complete",
  "content": [{ "type": "text", "text": "{\"temperature\": 22.5}" }],
  "structuredContent": { "temperature": 22.5 },
  "isError": false
}
```

| Field               | Notes                                                                                                                                                                         |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `content`           | `ContentBlock[]`: `text`, `image` (`data` b64 + `mimeType`), `audio`, `resource_link`, `resource` (embedded)                                                                  |
| `structuredContent` | Any JSON value (object, array, scalar, null). MUST conform to `outputSchema` if given; clients SHOULD validate. SHOULD also be serialized into a text block for older clients |
| `isError`           | Tool execution error (model can self-correct). Protocol errors (unknown tool, bad params) are JSON-RPC errors (`-32602`)                                                      |

Content blocks may carry `annotations: {audience?: ("user"|"assistant")[], priority?: 0..1,
lastModified?: ISO8601}`. A `resource_link` need not appear in `resources/list`.

Client SHOULDs: confirm sensitive calls, show inputs before sending, validate results, set
timeouts, log calls, never auto-dereference network `$ref` in schemas.

### Stateful tools

No protocol session. Servers return an explicit handle (e.g. `structuredContent.basket_id`) and
take it as an argument on later calls. The handle is just a string to the protocol.

### MRTR on `tools/call`

The server may return `resultType: "input_required"`; the client fulfils `inputRequests` and
retries with a new JSON-RPC id plus `inputResponses` and the echoed `requestState`. See
[utilities.md](utilities.md#multi-round-trip-requests-mrtr).

## Resources

Capability: `resources: { subscribe?: boolean, listChanged?: boolean }`.

| Method                                 | Params                                                      | Result                                                                                   |
| -------------------------------------- | ----------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `resources/list`                       | `{cursor?}`                                                 | `{resources: Resource[], nextCursor?, ttlMs, cacheScope}`                                |
| `resources/templates/list`             | `{cursor?}`                                                 | `{resourceTemplates: ResourceTemplate[], nextCursor?, ttlMs, cacheScope}`                |
| `resources/read`                       | `{uri, inputResponses?, requestState?}`                     | `{contents: (Text\|Blob)ResourceContents[], ttlMs, cacheScope}` or `InputRequiredResult` |
| `notifications/resources/list_changed` | listen `{resourcesListChanged: true}`; needs `listChanged`  | —                                                                                        |
| `notifications/resources/updated`      | listen `{resourceSubscriptions: [uri…]}`; needs `subscribe` | `{uri}`                                                                                  |

`resources/subscribe` and `resources/unsubscribe` are **removed** in 2026-07-28 (legacy only).

### Types

| Type                   | Fields                                                                                                                           |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `Resource`             | `uri`, `name`, `title?`, `description?`, `icons?`, `mimeType?`, `annotations?`, `size?` (bytes), `_meta?`                        |
| `ResourceTemplate`     | `uriTemplate` (RFC 6570), `name`, `title?`, `description?`, `icons?`, `mimeType?` (only if all matches share it), `annotations?` |
| `TextResourceContents` | `uri`, `mimeType?`, `text`                                                                                                       |
| `BlobResourceContents` | `uri`, `mimeType?`, `blob` (base64)                                                                                              |

`resources/read` MAY return several contents (e.g. a directory read returns its files).

```json
{
  "resultType": "complete",
  "contents": [
    { "uri": "file:///project/src/main.rs", "mimeType": "text/x-rust", "text": "fn main() {}" }
  ],
  "ttlMs": 60000,
  "cacheScope": "private"
}
```

### URI schemes

| Scheme     | Meaning                                                                               |
| ---------- | ------------------------------------------------------------------------------------- |
| `https://` | Client may fetch directly from the web; servers use it only when that works           |
| `file://`  | Filesystem-like; need not be a real filesystem. `inode/directory` (XDG MIME) for dirs |
| `git://`   | Git integration                                                                       |
| custom     | Must follow RFC 3986 (e.g. `skill://` in the Skills extension)                        |

### Errors

Not found → `-32602` with `data.uri` (was `-32002`; clients SHOULD accept both). Internal →
`-32603`. A server MUST NOT return empty `contents` for a missing resource.

### Template expansion (client side)

A CLI that reads from a template must expand RFC 6570 itself (`file:///{path}` + `path=src/a.rs`
→ `file:///src/a.rs`) and then call `resources/read` with the concrete URI. Use
`completion/complete` with `ref/resource` to suggest variable values.

## Prompts

Capability: `prompts: { listChanged?: boolean }`.

| Method                               | Params                                                              | Result                                                               |
| ------------------------------------ | ------------------------------------------------------------------- | -------------------------------------------------------------------- |
| `prompts/list`                       | `{cursor?}`                                                         | `{prompts: Prompt[], nextCursor?, ttlMs, cacheScope}`                |
| `prompts/get`                        | `{name, arguments?: {[k]: string}, inputResponses?, requestState?}` | `{description?, messages: PromptMessage[]}` or `InputRequiredResult` |
| `notifications/prompts/list_changed` | listen `{promptsListChanged: true}`                                 | —                                                                    |

| Type             | Fields                                                                     |
| ---------------- | -------------------------------------------------------------------------- |
| `Prompt`         | `name`, `title?`, `description?`, `icons?`, `arguments?: PromptArgument[]` |
| `PromptArgument` | `name`, `title?`, `description?`, `required?`                              |
| `PromptMessage`  | `role: "user" \| "assistant"`, `content: ContentBlock`                     |

Arguments are **strings only**. Errors: unknown prompt or missing required argument → `-32602`.

```json
{
  "method": "prompts/get",
  "params": { "name": "code_review", "arguments": { "code": "def hello(): pass" } }
}
```

```json
{
  "resultType": "complete",
  "description": "Code review prompt",
  "messages": [
    { "role": "user", "content": { "type": "text", "text": "Please review this Python code: ..." } }
  ]
}
```

`prompts/get` has no `ttlMs`/`cacheScope` (not a `CacheableResult`).

## Completion

Capability: `completions: {}`.

| Method                | Params                                                                  | Result                                                      |
| --------------------- | ----------------------------------------------------------------------- | ----------------------------------------------------------- |
| `completion/complete` | `{ref, argument: {name, value}, context?: {arguments?: {[k]: string}}}` | `{completion: {values: string[] (≤100), total?, hasMore?}}` |

| `ref.type`     | Shape                                           | Completes               |
| -------------- | ----------------------------------------------- | ----------------------- |
| `ref/prompt`   | `{type: "ref/prompt", name}`                    | A prompt argument       |
| `ref/resource` | `{type: "ref/resource", uri}` (URI or template) | A URI-template variable |

Pass already-chosen values in `context.arguments` for dependent completions.

```json
{
  "method": "completion/complete",
  "params": {
    "ref": { "type": "ref/prompt", "name": "code_review" },
    "argument": { "name": "framework", "value": "fla" },
    "context": { "arguments": { "language": "python" } }
  }
}
```

Errors: `-32601` if unsupported, `-32602` bad ref/args. Clients SHOULD debounce and cache.

## Logging (deprecated)

Deprecated in 2026-07-28 (SEP-2577). Migrate to stderr (stdio) or OpenTelemetry.

- Capability: `logging: {}`.
- `logging/setLevel` is **removed**. The client sets `_meta["io.modelcontextprotocol/logLevel"]`
  on the individual request. Without it the server MUST NOT send `notifications/message` for that
  request.
- Messages flow only on that request's response stream (stdio: interleaved before the response),
  never on a `subscriptions/listen` stream.
- Levels (syslog): `debug`, `info`, `notice`, `warning`, `error`, `critical`, `alert`,
  `emergency`. Unknown level → `-32602`.

```json
{
  "jsonrpc": "2.0",
  "method": "notifications/message",
  "params": { "level": "error", "logger": "database", "data": { "error": "Connection failed" } }
}
```

Legacy (2025-11-25): `logging/setLevel {level}` sets a session-wide level and messages may arrive
at any time.

## Caching hints

`ttlMs` (integer ms ≥ 0) and `cacheScope` (`"public"` | `"private"`) are required on complete
results of `server/discover`, `tools/list`, `prompts/list`, `resources/list`,
`resources/templates/list`, `resources/read`. Details in
[utilities.md](utilities.md#caching-ttlms-cachescope).

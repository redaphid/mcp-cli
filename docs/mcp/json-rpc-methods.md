# JSON-RPC method index

Every request and notification in MCP `2026-07-28`, plus the legacy (`2025-11-25`) methods a
dual-era client still meets, and the official extension methods.

**Sources**: `schema/2026-07-28/schema.ts` and `schema/2025-11-25/schema.ts` in
`modelcontextprotocol/modelcontextprotocol` at commit `1df64b2`
(`ClientRequest`, `ClientNotification`, `ServerNotification`, `ServerResult` unions);
<https://modelcontextprotocol.io/specification/2026-07-28/changelog>;
`modelcontextprotocol/ext-tasks` `schema/2026-07-28/schema.ts`;
<https://modelcontextprotocol.io/extensions/skills/overview>.

Legend: **C→S** client to server, **S→C** server to client. "Input" = carried inside an
`InputRequiredResult.inputRequests` (MRTR), not sent as its own message. Every 2026-07-28 request
also carries the required `_meta` envelope; every result carries `resultType`. "Cache" = result
has required `ttlMs` + `cacheScope`. "MRTR" = may return `input_required`.

## Core requests (2026-07-28)

| Method                     | Dir | Gate (server cap unless noted)                                                                         | Params                                                                                                            | Result                                                                  | Cache | MRTR |
| -------------------------- | --- | ------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- | ----- | ---- |
| `server/discover`          | C→S | none (MUST implement)                                                                                  | `{}`                                                                                                              | `{supportedVersions, capabilities, instructions?}` + `_meta.serverInfo` | yes   | no   |
| `tools/list`               | C→S | `tools`                                                                                                | `{cursor?}`                                                                                                       | `{tools: Tool[], nextCursor?}`                                          | yes   | no   |
| `tools/call`               | C→S | `tools`                                                                                                | `{name, arguments?, inputResponses?, requestState?}`                                                              | `{content[], structuredContent?, isError?}`                             | no    | yes  |
| `resources/list`           | C→S | `resources`                                                                                            | `{cursor?}`                                                                                                       | `{resources: Resource[], nextCursor?}`                                  | yes   | no   |
| `resources/templates/list` | C→S | `resources`                                                                                            | `{cursor?}`                                                                                                       | `{resourceTemplates: ResourceTemplate[], nextCursor?}`                  | yes   | no   |
| `resources/read`           | C→S | `resources`                                                                                            | `{uri, inputResponses?, requestState?}`                                                                           | `{contents: ResourceContents[]}`                                        | yes   | yes  |
| `prompts/list`             | C→S | `prompts`                                                                                              | `{cursor?}`                                                                                                       | `{prompts: Prompt[], nextCursor?}`                                      | yes   | no   |
| `prompts/get`              | C→S | `prompts`                                                                                              | `{name, arguments?: {[k]: string}, inputResponses?, requestState?}`                                               | `{description?, messages: PromptMessage[]}`                             | no    | yes  |
| `completion/complete`      | C→S | `completions`                                                                                          | `{ref: {type:"ref/prompt",name} \| {type:"ref/resource",uri}, argument: {name, value}, context?: {arguments?}}`   | `{completion: {values (≤100), total?, hasMore?}}`                       | no    | no   |
| `subscriptions/listen`     | C→S | per filter: `tools.listChanged`, `prompts.listChanged`, `resources.listChanged`, `resources.subscribe` | `{notifications: {toolsListChanged?, promptsListChanged?, resourcesListChanged?, resourceSubscriptions?: uri[]}}` | Long-lived; final `{}` + `_meta.subscriptionId` on graceful close       | no    | no   |

## Core notifications (2026-07-28)

| Method                                     | Dir      | Delivered on                                                        | Params                                                       |
| ------------------------------------------ | -------- | ------------------------------------------------------------------- | ------------------------------------------------------------ |
| `notifications/cancelled`                  | C→S, S→C | stdio (C→S any request); S→C only to end a listen                   | `{requestId, reason?}`                                       |
| `notifications/progress`                   | S→C      | The request's response stream                                       | `{progressToken, progress, total?, message?}`                |
| `notifications/message`                    | S→C      | Response stream of a request that set `_meta.logLevel` (deprecated) | `{level, logger?, data}`                                     |
| `notifications/subscriptions/acknowledged` | S→C      | Listen stream, first message                                        | `{notifications: <honored filter>}` + `_meta.subscriptionId` |
| `notifications/tools/list_changed`         | S→C      | Listen stream                                                       | `{}` + `_meta.subscriptionId`                                |
| `notifications/prompts/list_changed`       | S→C      | Listen stream                                                       | `{}` + `_meta.subscriptionId`                                |
| `notifications/resources/list_changed`     | S→C      | Listen stream                                                       | `{}` + `_meta.subscriptionId`                                |
| `notifications/resources/updated`          | S→C      | Listen stream                                                       | `{uri}` + `_meta.subscriptionId`                             |

## Input requests (MRTR, 2026-07-28)

Gated by the **client** capability declared on the request that triggered them.

| Method                   | Gate (client cap)                           | Params                                                                                                                                   | Response (in `inputResponses`)                |
| ------------------------ | ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- |
| `elicitation/create`     | `elicitation` (`form`/`url`)                | form: `{mode?:"form", message, requestedSchema}`; url: `{mode:"url", message, url}`                                                      | `{action: accept\|decline\|cancel, content?}` |
| `sampling/createMessage` | `sampling` (+`sampling.tools`) — deprecated | `{messages, maxTokens, systemPrompt?, modelPreferences?, includeContext?, temperature?, stopSequences?, metadata?, tools?, toolChoice?}` | `{role, content, model, stopReason?}`         |
| `roots/list`             | `roots` — deprecated                        | `{}`                                                                                                                                     | `{roots: [{uri: "file://…", name?}]}`         |

## Extension methods

| Method                                                            | Dir | Extension (server + client `extensions`)                    | Params                     | Result                                            |
| ----------------------------------------------------------------- | --- | ----------------------------------------------------------- | -------------------------- | ------------------------------------------------- |
| `tasks/get`                                                       | C→S | `io.modelcontextprotocol/tasks`                             | `{taskId}`                 | Task (`status`, `result`/`error`/`inputRequests`) |
| `tasks/update`                                                    | C→S | `io.modelcontextprotocol/tasks`                             | `{taskId, inputResponses}` | ack                                               |
| `tasks/cancel`                                                    | C→S | `io.modelcontextprotocol/tasks`                             | `{taskId}`                 | ack                                               |
| `notifications/tasks`                                             | S→C | `io.modelcontextprotocol/tasks` (listen `taskIds`)          | full task state            | —                                                 |
| `skills/list`                                                     | C→S | `io.modelcontextprotocol/skills`                            | `{cursor?}`                | `{skills[], nextCursor?}` + cache                 |
| `skills/get`                                                      | C→S | `io.modelcontextprotocol/skills`                            | `{uri}`                    | skill entry + cache                               |
| `resources/directory/read`                                        | C→S | `io.modelcontextprotocol/skills` with `directoryRead: true` | `{uri, cursor?}`           | directory children                                |
| `events/list`, `events/poll`, `events/stream`, `events/subscribe` | C→S | `io.modelcontextprotocol/events` (Beta)                     | see ext docs               | not detailed here (unverified shapes)             |

A task-capable server may answer a supported request with `{resultType: "task", taskId, status, …}`
(`CreateTaskResult`).

## Legacy-only methods (2025-11-25 and earlier)

Removed in 2026-07-28 but still spoken by legacy servers, and by mcp-cli today (see
[sdk-mapping.md](sdk-mapping.md)).

| Method                                                                        | Dir  | Gate                                    | Params → result                                                                                              | 2026-07-28 replacement                         |
| ----------------------------------------------------------------------------- | ---- | --------------------------------------- | ------------------------------------------------------------------------------------------------------------ | ---------------------------------------------- |
| `initialize`                                                                  | C→S  | —                                       | `{protocolVersion, capabilities, clientInfo}` → `{protocolVersion, capabilities, serverInfo, instructions?}` | per-request `_meta` + `server/discover`        |
| `notifications/initialized`                                                   | C→S  | —                                       | `{}`                                                                                                         | none                                           |
| `ping`                                                                        | both | —                                       | `{}` → `{}`                                                                                                  | none (`server/discover` as liveness)           |
| `logging/setLevel`                                                            | C→S  | `logging`                               | `{level}` → `{}`                                                                                             | `_meta["io.modelcontextprotocol/logLevel"]`    |
| `resources/subscribe`                                                         | C→S  | `resources.subscribe`                   | `{uri}` → `{}`                                                                                               | `subscriptions/listen {resourceSubscriptions}` |
| `resources/unsubscribe`                                                       | C→S  | `resources.subscribe`                   | `{uri}` → `{}`                                                                                               | cancel the listen                              |
| `notifications/roots/list_changed`                                            | C→S  | client `roots.listChanged`              | `{}`                                                                                                         | none                                           |
| `elicitation/create`                                                          | S→C  | client `elicitation`                    | real server→client request                                                                                   | MRTR input request                             |
| `sampling/createMessage`                                                      | S→C  | client `sampling`                       | real server→client request                                                                                   | MRTR input request                             |
| `roots/list`                                                                  | S→C  | client `roots`                          | real server→client request                                                                                   | MRTR input request                             |
| `notifications/elicitation/complete`                                          | S→C  | client `elicitation.url`                | `{elicitationId}`                                                                                            | retry the original request                     |
| `tasks/get`, `tasks/result`, `tasks/list`, `tasks/cancel`                     | both | `tasks` capability (core, experimental) | task-augmented requests via `params.task`                                                                    | Tasks extension                                |
| `notifications/tasks/status`                                                  | both | `tasks`                                 | task state                                                                                                   | `notifications/tasks` (extension)              |
| unsolicited `notifications/*/list_changed`, `notifications/resources/updated` | S→C  | caps as above                           | arrive any time on the session (stdio or GET SSE)                                                            | only on a listen stream                        |

## HTTP status pairing (Streamable HTTP, 2026-07-28)

| Situation                            | HTTP | JSON-RPC                                              |
| ------------------------------------ | ---- | ----------------------------------------------------- |
| Request OK                           | 200  | result (JSON or SSE)                                  |
| Notification accepted                | 202  | no body                                               |
| Missing required `_meta` field       | 400  | `-32602`                                              |
| Header/body mismatch, missing header | 400  | `-32020`                                              |
| Missing client capability            | 400  | `-32021`                                              |
| Unsupported protocol version         | 400  | `-32022`                                              |
| Unknown method                       | 404  | `-32601`                                              |
| GET/DELETE on modern-only server     | 405  | —                                                     |
| Bad `Origin`                         | 403  | optional error without `id`                           |
| Missing/invalid token                | 401  | `WWW-Authenticate` challenge                          |
| Insufficient scope                   | 403  | `WWW-Authenticate: Bearer error="insufficient_scope"` |

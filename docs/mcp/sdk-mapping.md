# SDK mapping: `@modelcontextprotocol/client` 2.4.0

How each MCP method maps onto the TypeScript client SDK this repo uses, and what mcp-cli calls
today.

**Sources**: `node_modules/@modelcontextprotocol/client` 2.4.0 (`package.json`
`"@modelcontextprotocol/client": "^2.4.0"`), read from `dist/client-BTIWJvaF.d.mts`,
`dist/index-BCNZS4Ap.d.mts`, `dist/index.d.mts`, `dist/ext/skills/index.d.mts`, and the protocol
constants in `@modelcontextprotocol/core` 2.4.0. mcp-cli usage from `grep` over `src/` at commit
`1f61c83`.

## Era support in the SDK

| Constant / option                             | Value in 2.4.0                                                       |
| --------------------------------------------- | -------------------------------------------------------------------- |
| `LATEST_PROTOCOL_VERSION`                     | `"2025-11-25"` (latest **legacy** version)                           |
| `SUPPORTED_PROTOCOL_VERSIONS`                 | `2025-11-25`, `2025-06-18`, `2025-03-26`, `2024-11-05`, `2024-10-07` |
| `FIRST_MODERN_PROTOCOL_VERSION` / modern list | `"2026-07-28"`                                                       |
| `ClientOptions.versionNegotiation.mode`       | `'legacy'` (**default**), `'auto'`, `{pin: '2026-07-28'}`            |

- `'legacy'`: plain `initialize` handshake, byte-identical to a 2025 client. Cannot talk to a
  modern-only server.
- `'auto'`: probes `server/discover` at `connect()`. On the SDK's own `StdioClientTransport` the
  probe runs on a **disposable sibling process** (one extra spawn per connect, stderr discarded);
  HTTP probes in place. stdio timeout → legacy fallback; HTTP timeout → error. Probe policy:
  `probe: {timeoutMs?, maxRetries?}`.
- `{pin}`: modern at exactly that version, no fallback.
- `connect(transport, {prior})` adopts a cached verdict (`{kind: 'modern', discover}` built from
  `getDiscoverResult()`, or a legacy verdict) with zero probe round trips. This is the hook for the
  spec's "cache the era per server" advice.
- On a modern connection the SDK auto-attaches the `_meta` envelope (protocolVersion, clientInfo,
  clientCapabilities) to every request; user `_meta` keys win.

mcp-cli constructs `new Client({name: 'mcp-cli', version}, {capabilities: {}})` with no
`versionNegotiation` (`src/client.ts`), so **mcp-cli speaks legacy only** and declares no client
capabilities. AGENTS.md records this as deliberate ("`'auto'` adds a probe round trip").

## Method → SDK → mcp-cli

| Spec method                                         | SDK call (`Client`)                                                                                                                                                                                                            | Era                                                             | mcp-cli today                                                          |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------- | ---------------------------------------------------------------------- |
| `initialize` + `notifications/initialized`          | `connect(transport)` (legacy / fallback)                                                                                                                                                                                       | legacy                                                          | **used** (`connectToServer`)                                           |
| `server/discover`                                   | `discover()`; probe in `connect()`; `getDiscoverResult()`                                                                                                                                                                      | modern                                                          | not used                                                               |
| (identity / caps / instructions)                    | `getServerVersion()`, `getServerCapabilities()`, `getInstructions()`, `getProtocolEra()`, `getNegotiatedProtocolVersion()`                                                                                                     | both                                                            | `getInstructions()` used (`list`, `info`, daemon)                      |
| `ping`                                              | `ping()`                                                                                                                                                                                                                       | legacy                                                          | not used (daemon "ping" is its own socket message)                     |
| `tools/list`                                        | `listTools(params?, {cacheMode?})` — no cursor = walks all pages (cap `listMaxPages`, default 64) and caches                                                                                                                   | both                                                            | **used**; keeps only `name`, `description`, `inputSchema` (`ToolInfo`) |
| `tools/call`                                        | `callTool({name, arguments}, {timeout, onprogress, signal, toolDefinition, allowInputRequired, resetTimeoutOnProgress, maxTotalTimeout})`; validates `structuredContent` against cached `outputSchema`; mirrors `x-mcp-header` | both                                                            | **used** (`timeout` only); output printed via `formatToolResult`       |
| `resources/list`                                    | `listResources(params?, {cacheMode?})`                                                                                                                                                                                         | both                                                            | not used                                                               |
| `resources/templates/list`                          | `listResourceTemplates(params?, {cacheMode?})`                                                                                                                                                                                 | both                                                            | not used                                                               |
| `resources/read`                                    | `readResource({uri}, {cacheMode?})`; honours `ttlMs`/`cacheScope`                                                                                                                                                              | both                                                            | **used** (`read` command, skills)                                      |
| `resources/subscribe` / `unsubscribe`               | `subscribeResource({uri})`, `unsubscribeResource({uri})`                                                                                                                                                                       | legacy                                                          | not used                                                               |
| `subscriptions/listen`                              | `listen(filter) → McpSubscription {honoredFilter, close(), closed}`; notifications go to `setNotificationHandler` handlers                                                                                                     | modern (throws `MethodNotSupportedByProtocolVersion` on legacy) | not used                                                               |
| list-changed auto-refresh                           | `ClientOptions.listChanged: {tools?, prompts?, resources?: {onChanged}}`; modern: auto-opens a listen (`autoOpenedSubscription`)                                                                                               | both                                                            | not used                                                               |
| `prompts/list`                                      | `listPrompts(params?, {cacheMode?})`                                                                                                                                                                                           | both                                                            | not used                                                               |
| `prompts/get`                                       | `getPrompt({name, arguments})`                                                                                                                                                                                                 | both                                                            | not used                                                               |
| `completion/complete`                               | `complete({ref, argument, context?})`                                                                                                                                                                                          | both                                                            | not used                                                               |
| `logging/setLevel`                                  | `setLoggingLevel(level)` (deprecated)                                                                                                                                                                                          | legacy                                                          | not used                                                               |
| per-request log level                               | pass `_meta: {[LOG_LEVEL_META_KEY]: level}` in params                                                                                                                                                                          | modern                                                          | not used                                                               |
| `notifications/message`, `notifications/progress`   | `setNotificationHandler(...)`; progress via `onprogress` option                                                                                                                                                                | both                                                            | not used                                                               |
| `notifications/cancelled`                           | `options.signal` (AbortSignal); timeouts cancel                                                                                                                                                                                | both                                                            | indirect (timeouts via `MCP_TIMEOUT`)                                  |
| `notifications/roots/list_changed`                  | `sendRootsListChanged()` (deprecated)                                                                                                                                                                                          | legacy                                                          | not used                                                               |
| `elicitation/create`                                | `setRequestHandler('elicitation/create', handler)` + declare `capabilities.elicitation`. Legacy: answers server requests. Modern: same handler auto-fulfils MRTR                                                               | both                                                            | not used (no handler, capability not declared)                         |
| `sampling/createMessage`                            | `setRequestHandler('sampling/createMessage', …)` + `capabilities.sampling`                                                                                                                                                     | both                                                            | not used                                                               |
| `roots/list`                                        | `setRequestHandler('roots/list', …)` + `capabilities.roots`                                                                                                                                                                    | both                                                            | not used                                                               |
| MRTR (`input_required`)                             | `ClientOptions.inputRequired: {autoFulfill = true, maxRounds = 10}`; manual: `allowInputRequired: true` + `withInputRequired(schema)`, `isInputRequiredResult()`                                                               | modern                                                          | n/a (legacy only)                                                      |
| Tasks (`tasks/get`, `tasks/update`, `tasks/cancel`) | No dedicated `Client` method in 2.4.0; legacy task types exported (`GetTaskRequest`, `CancelTaskRequest`, `ListTasksRequest`, `GetTaskPayloadRequest`); use `client.request({method, params}, schema)`                         | both                                                            | not used                                                               |
| `skills/list`, `skills/get`                         | `new SkillsClient(client).list()` / `.get(uri)` (`@modelcontextprotocol/client/ext/skills`)                                                                                                                                    | both (legacy via `initialize` `capabilities.extensions`)        | **used** (`skills`, `skill`, `info`)                                   |
| skill file read + verify                            | `SkillsClient.read(skill, ref?)` (size + sha256 + frontmatter checks)                                                                                                                                                          | both                                                            | **used** (`skill <server> <ref> [path]`)                               |
| `resources/directory/read`                          | `SkillsClient.readDirectory(uri)` (needs `directoryRead`)                                                                                                                                                                      | both                                                            | not used                                                               |
| custom / extension method                           | `client.request({method, params}, resultSchema, options)`                                                                                                                                                                      | both                                                            | not used                                                               |

### Transports

| Spec transport        | SDK class                                                     | mcp-cli                                  |
| --------------------- | ------------------------------------------------------------- | ---------------------------------------- |
| stdio                 | `StdioClientTransport` (`@modelcontextprotocol/client/stdio`) | **used** (`stderr: 'pipe'`)              |
| Streamable HTTP       | `StreamableHTTPClientTransport`                               | **used** (subclass `NamedHttpTransport`) |
| HTTP+SSE (deprecated) | `SSEClientTransport`                                          | not used                                 |
| in-process (tests)    | `InMemoryTransport`                                           | not used                                 |

### Auth

| Need                                                                      | SDK                                                                                 | mcp-cli                                 |
| ------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- | --------------------------------------- |
| Full OAuth 2.1 flow (PRM, AS metadata, CIMD/DCR, PKCE, `resource`, `iss`) | `auth(provider, {serverUrl, ...})` with an `OAuthClientProvider`                    | **used** (`src/oauth.ts`, `auth login`) |
| Machine-to-machine                                                        | `ClientCredentialsProvider`, `PrivateKeyJwtProvider`, `StaticPrivateKeyJwtProvider` | not used                                |
| Enterprise / cross-app access                                             | `CrossAppAccessProvider`, `discoverAndRequestJwtAuthGrant`                          | not used                                |
| DPoP                                                                      | `withDpop`, `generateDpopKeyPair`                                                   | not used                                |
| Fetch middleware                                                          | `withOAuth`, `withLogging`, `applyMiddlewares`                                      | not used                                |

### Response cache

`ClientOptions`: `responseCacheStore` (a `ResponseCacheStore`; `InMemoryResponseCacheStore` is
exported), `defaultCacheTtlMs` (default `0`), `cachePartition`, `listMaxPages`. Per call
`cacheMode: 'use' | 'refresh' | 'bypass'`. Server TTL capped at `MAX_CACHE_TTL_MS` (24 h). A
missing `cacheScope` is treated as `private`. A short-lived CLI only benefits if the store is
persistent (custom `ResponseCacheStore` on disk) or lives in the daemon.

## Daemon socket (mcp-cli internal)

`src/daemon.ts` / `src/daemon-client.ts` proxy a subset over a Unix socket: `ping`, `listTools`,
`callTool`, `getInstructions`, `listSkills`, `getSkill`, `readSkillFile`, `readResource`, `close`.
A daemon from an older build answers unknown types with `DaemonRequestUnsupportedError` and the
CLI falls back to a direct connection. New primitives need new socket message types (or a generic
`request {method, params}` passthrough).

## What changes if mcp-cli goes modern

1. Set `versionNegotiation: {mode: 'auto'}` (or `{pin: '2026-07-28'}` per server config) and
   persist the verdict per server; pass it back as `connect(..., {prior})` to skip the probe.
2. Declare client capabilities only for features the CLI handles (e.g. `elicitation: {form: {}}`
   when stdin is a TTY), and register the matching `setRequestHandler`.
3. Expect `tools/list` to drop tools with invalid `x-mcp-header` on HTTP (SDK does this).
4. Replace any subscribe flow with `listen()`; remove `ping` usage on modern servers.
5. Handle the `resultType: "task"` result if the tasks extension is declared.

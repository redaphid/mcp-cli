# Client primitives (2026-07-28)

Features a **client** offers to servers: elicitation, sampling, roots. In 2026-07-28 none of them
is a server-initiated JSON-RPC request any more. The server embeds them in an
`InputRequiredResult` and the client answers by retrying the original request
([MRTR](utilities.md#multi-round-trip-requests-mrtr)). Only `tools/call`, `prompts/get` and
`resources/read` can return `input_required`.

**Sources** (revision `2026-07-28`, spec repo commit `1df64b2`):

- <https://modelcontextprotocol.io/specification/2026-07-28/client/elicitation>
- <https://modelcontextprotocol.io/specification/2026-07-28/client/sampling>
- <https://modelcontextprotocol.io/specification/2026-07-28/client/roots>
- <https://modelcontextprotocol.io/specification/2026-07-28/basic/patterns/mrtr>

| Feature     | Status in 2026-07-28 | Client capability              | Input request method     | Input response type   |
| ----------- | -------------------- | ------------------------------ | ------------------------ | --------------------- |
| Elicitation | Active               | `elicitation: {form?, url?}`   | `elicitation/create`     | `ElicitResult`        |
| Sampling    | **Deprecated**       | `sampling: {context?, tools?}` | `sampling/createMessage` | `CreateMessageResult` |
| Roots       | **Deprecated**       | `roots: {}`                    | `roots/list`             | `ListRootsResult`     |

A server MUST NOT put an input request in `inputRequests` that the client did not declare in this
request's `clientCapabilities`. Declaring nothing (`{}`) is valid: the server then either works
without the input or fails with `-32021 MissingRequiredClientCapability`.

## Elicitation

Server asks the **user** for input.

### Capability

```json
{ "elicitation": { "form": {}, "url": {} } }
```

An empty `elicitation: {}` means form only. A client that declares `elicitation` MUST support at
least one mode. A request without `mode` is form mode.

### Form mode

`params: {mode?: "form", message, requestedSchema}`. The schema is a flat object whose properties
are only:

| Property kind    | Schema                                                                                                                             |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| string           | `{type:"string", title?, description?, minLength?, maxLength?, format?, default?}`; `format` ∈ `email`, `uri`, `date`, `date-time` |
| number / integer | `{type:"number"\|"integer", minimum?, maximum?, default?}`                                                                         |
| boolean          | `{type:"boolean", default?}`                                                                                                       |
| single-select    | `{type:"string", enum:[…]}` or `{type:"string", oneOf:[{const, title}…]}`                                                          |
| multi-select     | `{type:"array", items:{type:"string", enum:[…]}}` or `items:{anyOf:[{const,title}…]}`, `minItems?`, `maxItems?`                    |

Servers MUST NOT request secrets (passwords, API keys) in form mode.

### URL mode

`params: {mode: "url", message, url}`. For out-of-band flows that must not pass through the client
(third-party OAuth, API key entry, payments). Not for authorizing the client to the MCP server.

Client MUSTs: never pre-fetch the URL; never open it without explicit consent; show the full URL
first; open it so neither client nor LLM can see the page or inputs. SHOULD highlight the domain
and warn on Punycode.

`action: "accept"` means the user consented, not that the flow finished. The client retries the
original request; the server decides from `requestState` whether the flow completed. The client
SHOULD offer manual retry/cancel. `notifications/elicitation/complete` and `elicitationId`
(2025-11-25) are removed.

### `ElicitResult`

```json
{ "action": "accept", "content": { "name": "octocat" } }
```

| `action`  | Meaning                         | `content`      |
| --------- | ------------------------------- | -------------- |
| `accept`  | User submitted / confirmed      | Form mode only |
| `decline` | User explicitly refused         | —              |
| `cancel`  | User dismissed without choosing | —              |

`content` values: `string | number | boolean | string[]`. Clients SHOULD validate against the
schema and MUST show which server is asking.

### What a CLI should offer

| Situation       | Behaviour                                                                                          |
| --------------- | -------------------------------------------------------------------------------------------------- |
| TTY, form mode  | Prompt per property (type-aware, defaults pre-filled), then confirm                                |
| TTY, URL mode   | Print server name + full URL, ask y/N, then open the browser or print it                           |
| Non-interactive | Do not declare `elicitation`; or answer from `--input key=value` / a JSON file; otherwise `cancel` |
| Scripted        | `--elicit-response '{"action":"accept","content":{…}}'` keyed by input id                          |

## Sampling (deprecated)

Server asks the client's **LLM** for a completion. Deprecated (SEP-2577); migration: servers call
LLM provider APIs directly. Remains functional until at least the first revision on or after
2027-07-28.

### `CreateMessageRequest.params`

| Field                                         | Notes                                                                                         |
| --------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `messages`                                    | `SamplingMessage[]`: `{role, content}`; content text, image, audio, `tool_use`, `tool_result` |
| `maxTokens`                                   | Required; client MUST respect                                                                 |
| `systemPrompt?`                               | Client MAY modify or omit                                                                     |
| `modelPreferences?`                           | `{hints?: [{name}], costPriority?, speedPriority?, intelligencePriority?}` (0..1)             |
| `includeContext?`                             | `"none"` (default). `"thisServer"`/`"allServers"` deprecated                                  |
| `temperature?`, `stopSequences?`, `metadata?` | Provider passthrough                                                                          |
| `tools?`, `toolChoice?`                       | Only if client declared `sampling.tools`; `toolChoice.mode` ∈ `auto`, `required`, `none`      |

### `CreateMessageResult`

`{role: "assistant", content, model, stopReason?}`; `stopReason` ∈ `endTurn`, `stopSequence`,
`maxTokens`, `toolUse`, or provider-specific. With tools: each `tool_use` must be answered by a
user message of only `tool_result` blocks with matching `toolUseId`.

### What a CLI should offer

Nothing by default (do not declare `sampling`). Optional: `--sampling-cmd <exe>` that pipes the
request JSON to a local program and reads a `CreateMessageResult`, always behind a human approval
prompt. Low priority given the deprecation.

## Roots (deprecated)

Server asks which filesystem roots it may use. Deprecated (SEP-2577); migration: pass paths as
tool arguments, resource URIs, or server config. `notifications/roots/list_changed` is removed in
2026-07-28 (legacy clients still send it).

```json
{ "roots": [{ "uri": "file:///home/user/projects/myproject", "name": "My Project" }] }
```

`Root.uri` MUST be `file://`. Clients MUST only expose roots the user approved and SHOULD validate
paths.

### What a CLI should offer

Declare `roots` only when the user passes `--root <dir>` (repeatable) or config lists roots;
answer `roots/list` from that list. With no roots configured, do not declare the capability.

## Legacy era (2025-11-25) for dual-era clients

On a legacy connection these are real server→client JSON-RPC requests (`elicitation/create`,
`sampling/createMessage`, `roots/list`) arriving on stdio or an HTTP SSE stream, and the client
answers with a JSON-RPC response. URL-mode elicitation may also end with
`notifications/elicitation/complete`, and the server may reject a call with `-32042` (URL
elicitation required). A long-running client (daemon) is needed to receive them at any time.

## Hard parts for a short-lived CLI

- **Modern era**: MRTR is synchronous from the client's view: the input request arrives in the
  response to the command the user just ran, so a one-shot process can prompt and retry. No
  stream needed.
- **Legacy era**: requests can arrive mid-call on the same channel, which a one-shot process also
  sees while it waits for its own response. The daemon (`src/daemon.ts`) has no TTY, so it cannot
  prompt; it must forward the request to the attached CLI process or decline.
- URL mode needs a browser and a way to retry later; a CLI should print the URL and offer
  `--retry`.

# MCP reference for mcp-cli

Client-implementer notes on the **Model Context Protocol, revision `2026-07-28`**, the latest
published revision as of 2026-12-07. Source material for turning mcp-cli into a docker-style
`mcp` CLI that exposes every primitive.

- Spec: <https://modelcontextprotocol.io/specification/2026-07-28> (`/specification/latest`
  resolves here)
- Schema: `schema/2026-07-28/schema.ts` in
  [modelcontextprotocol/modelcontextprotocol](https://github.com/modelcontextprotocol/modelcontextprotocol),
  read at commit `1df64b2` (2026-12-06)
- SDK: `@modelcontextprotocol/client` 2.4.0 (this repo's dependency)

| Page                                         | Contents                                                                                                                                                                                            |
| -------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [overview.md](overview.md)                   | Revision, stateless request model, version negotiation, `server/discover`, capabilities, transports (stdio, Streamable HTTP, deprecated HTTP+SSE), sessions, OAuth summary, changelog vs 2025-11-25 |
| [server-primitives.md](server-primitives.md) | Tools (schemas, annotations, `structuredContent`, `x-mcp-header`), resources, templates, prompts, completion, logging                                                                               |
| [client-primitives.md](client-primitives.md) | Elicitation, sampling, roots; what a CLI should offer                                                                                                                                               |
| [utilities.md](utilities.md)                 | MRTR, `subscriptions/listen`, cancellation, progress, pagination, caching, `_meta`, icons, ping, extensions (tasks, skills, others)                                                                 |
| [json-rpc-methods.md](json-rpc-methods.md)   | Every method and notification: direction, gate, params, result; legacy-only methods; HTTP status pairing                                                                                            |
| [sdk-mapping.md](sdk-mapping.md)             | Method → `@modelcontextprotocol/client` call → used by mcp-cli or not                                                                                                                               |
| [cli-gap-analysis.md](cli-gap-analysis.md)   | mcp-cli today vs proposed `mcp <object> <verb>` commands; what needs a stream or the daemon                                                                                                         |

## Five facts that change the design

1. **No `initialize`, no session, no `ping`.** Every request carries
   `_meta["io.modelcontextprotocol/protocolVersion"]` and `clientCapabilities`. A one-shot CLI
   fits the protocol better than before.
2. **mcp-cli is legacy-only today.** The SDK defaults to `versionNegotiation: 'legacy'`, so
   2026-07-28-only servers fail. Going modern means probing (`server/discover`) and caching the
   era per server.
3. **Server→client requests are gone.** Elicitation, sampling and roots arrive inside an
   `input_required` result of the command just run; the CLI prompts and retries.
4. **Change notifications need `subscriptions/listen`**, a long-lived request. That is a
   foreground `watch`/`events` command or a daemon job.
5. **Roots, sampling, logging, DCR and HTTP+SSE are deprecated**; tasks moved to an extension.

## Not covered or not confirmed

- The `draft` revision in the spec repo.
- Tasks and Events extension field-level shapes come from extension docs/schemas, not the core
  schema; Events methods are listed by name only.
- One spec inconsistency on server-side subscription teardown is noted in
  [overview.md](overview.md#unconfirmed--spec-inconsistencies).

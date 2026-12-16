/**
 * MCP server primitives beyond tools: resources, resource templates, prompts, completion,
 * logging and ping (spec revision 2025-11-25, the legacy era this CLI negotiates).
 *
 * One table of operations (`OPS`) runs on a connected SDK client; the direct connection
 * and the daemon both dispatch through `runOp`, so the two paths cannot drift.
 * The rest is pure: pagination, capability gates, completion references, prompt
 * arguments and prompt rendering.
 */

import type {
  Client,
  CompleteResult,
  GetPromptResult,
  Implementation,
  LoggingLevel,
  Prompt,
  PromptMessage,
  Resource,
  ResourceTemplateType,
  ServerCapabilities,
} from '@modelcontextprotocol/client';

import { getTimeoutMs } from './config.js';

// ============================================================================
// Data shapes
// ============================================================================

// ============================================================================
// Protocol eras
// ============================================================================

/** The first modern revision: no initialize, no session, no ping, no logging/setLevel */
export const MODERN_SINCE = '2026-07-28';

/**
 * Legacy = 2025-11-25 and older (initialize handshake, session-wide notifications);
 * modern = 2026-07-28 and newer (per-request _meta, subscriptions/listen)
 */
export type Era = 'legacy' | 'modern';

/** Revisions are dates (YYYY-MM-DD), so they compare as strings */
export function eraOf(protocolVersion: string | undefined): Era {
  return protocolVersion !== undefined && protocolVersion >= MODERN_SINCE ? 'modern' : 'legacy';
}

export type ProtocolMode = 'legacy' | 'auto' | { pin: string };

/**
 * MCP_PROTOCOL: unset or `legacy` keeps the initialize handshake (one round trip, the
 * default); `auto` probes server/discover and falls back to legacy; a revision such as
 * `2026-07-28` pins the modern era and fails on servers that do not offer it
 */
export function protocolMode(value = process.env.MCP_PROTOCOL): ProtocolMode {
  if (!value || value === 'legacy') return 'legacy';
  if (value === 'auto') return 'auto';
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return { pin: value };
  throw new Error(
    `MCP_PROTOCOL must be legacy, auto or a revision such as ${MODERN_SINCE}; got '${value}'`
  );
}

/** What the server told us about itself (initialize, or server/discover in the modern era) */
export interface ServerSummary {
  era?: Era;
  protocolVersion?: string;
  serverInfo?: Implementation;
  capabilities?: ServerCapabilities;
}

/** Every item of a paginated list, and how many pages it took */
export interface Listing<T> {
  items: T[];
  pages: number;
}

/** prompts/get arguments: the spec allows only string values */
export type PromptArgs = Record<string, string>;

/** completion/complete `ref` */
export type CompletionRef =
  | { type: 'ref/prompt'; name: string }
  | { type: 'ref/resource'; uri: string };

export interface CompletionRequest {
  ref: CompletionRef;
  argument: { name: string; value: string };
  context?: { arguments: Record<string, string> };
}

/** RFC 5424 severities, least severe first (logging/setLevel, notifications/message) */
export const LOG_LEVELS: LoggingLevel[] = [
  'debug',
  'info',
  'notice',
  'warning',
  'error',
  'critical',
  'alert',
  'emergency',
];

export type { Prompt, PromptMessage, Resource, ResourceTemplateType as ResourceTemplate };

// ============================================================================
// Pagination
// ============================================================================

/** Most pages a listing walks before giving up (the SDK's own default cap) */
export const MAX_PAGES = 64;

/**
 * Walk an opaque-cursor listing: the first request carries no cursor, each next one the
 * previous `nextCursor`, until a page has none. A repeated cursor or more than `maxPages`
 * pages is an error rather than an endless loop.
 */
export async function walkPages<T>(
  fetchPage: (cursor: string | undefined) => Promise<{ items: T[]; nextCursor?: string }>,
  maxPages = MAX_PAGES
): Promise<Listing<T>> {
  const items: T[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  for (let pages = 1; ; pages++) {
    const page = await fetchPage(cursor);
    items.push(...page.items);
    if (page.nextCursor === undefined) return { items, pages };
    if (seen.has(page.nextCursor)) {
      throw new Error(
        `Server returned a repeated cursor '${page.nextCursor}' after ${pages} pages`
      );
    }
    if (pages >= maxPages) throw new Error(`Listing has more than ${maxPages} pages; stopped`);
    seen.add(page.nextCursor);
    cursor = page.nextCursor;
  }
}

// ============================================================================
// Capability gates
// ============================================================================

/** Capability paths a command may need before it sends a request */
export type CapabilityPath =
  | 'resources'
  | 'resources.subscribe'
  | 'prompts'
  | 'completions'
  | 'logging';

/**
 * Whether the server advertised a capability: a top-level key counts when present (even
 * as `{}`), a nested flag such as `resources.subscribe` only when it is `true`
 */
export function hasCapability(
  capabilities: ServerCapabilities | Record<string, unknown> | undefined,
  path: CapabilityPath
): boolean {
  const [top, flag] = path.split('.');
  const value = (capabilities as Record<string, unknown> | undefined)?.[top];
  if (value === undefined || value === null) return false;
  if (!flag) return true;
  return (value as Record<string, unknown>)[flag] === true;
}

// ============================================================================
// Completion
// ============================================================================

/**
 * `complete <server> <target> ...`: a target with a URI scheme or a `{variable}` is a
 * resource template (`ref/resource`); anything else names a prompt (`ref/prompt`)
 */
export function completionRef(target: string): CompletionRef {
  return target.includes('://') || /\{[^}]+\}/.test(target)
    ? { type: 'ref/resource', uri: target }
    : { type: 'ref/prompt', name: target };
}

// ============================================================================
// Prompt arguments and rendering
// ============================================================================

function splitPair(pair: string): [string, string] {
  const eq = pair.indexOf('=');
  if (eq <= 0) throw new Error(`expected key=value, got '${pair}'`);
  return [pair.slice(0, eq), pair.slice(eq + 1)];
}

/**
 * Prompt arguments from positional words (`key=value`, or one JSON object) and `--arg`
 * pairs, which win. Values are strings, as prompts/get requires: `--arg n=5` sends "5",
 * and a JSON value that is not a string is refused rather than coerced.
 */
export function parsePromptArgs(words: string[], argPairs: string[]): PromptArgs {
  const args: PromptArgs = {};
  for (const word of words) {
    if (word.trimStart().startsWith('{')) {
      const parsed = JSON.parse(word) as Record<string, unknown>;
      for (const [key, value] of Object.entries(parsed)) {
        if (typeof value !== 'string') {
          throw new Error(`argument '${key}' must be a string (prompt arguments are strings)`);
        }
        args[key] = value;
      }
      continue;
    }
    const [key, value] = splitPair(word);
    args[key] = value;
  }
  for (const pair of argPairs) {
    const [key, value] = splitPair(pair);
    args[key] = value;
  }
  return args;
}

/** Decoded size of base64 text, without decoding it */
function base64Bytes(data: string): number {
  const padding = data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0;
  return Math.floor((data.length * 3) / 4) - padding;
}

function renderContent(content: PromptMessage['content']): string {
  switch (content.type) {
    case 'text':
      return content.text;
    case 'image':
    case 'audio':
      return `[${content.type} ${content.mimeType}, ${base64Bytes(content.data)} bytes]`;
    case 'resource': {
      const { resource } = content;
      const body = 'text' in resource ? `\n${resource.text}` : '';
      return `[resource ${resource.uri}]${body}`;
    }
    case 'resource_link':
      return `[resource_link ${content.uri}]`;
    default:
      return `[${(content as { type: string }).type}]`;
  }
}

/** prompts/get messages as `[role] text`, one per message; binary shown as a placeholder */
export function renderPromptMessages(messages: PromptMessage[]): string {
  return messages
    .map((message) => `[${message.role}] ${renderContent(message.content)}`)
    .join('\n');
}

// ============================================================================
// Operations (run on a connected client; shared by direct and daemon paths)
// ============================================================================

export interface OpParams {
  summary: Record<string, never>;
  listResources: Record<string, never>;
  listResourceTemplates: Record<string, never>;
  listPrompts: Record<string, never>;
  getPrompt: { name: string; arguments: PromptArgs };
  complete: CompletionRequest;
  ping: Record<string, never>;
}

export interface OpResults {
  summary: ServerSummary;
  listResources: Listing<Resource>;
  listResourceTemplates: Listing<ResourceTemplateType>;
  listPrompts: Listing<Prompt>;
  getPrompt: GetPromptResult;
  complete: CompleteResult;
  /** Round-trip milliseconds of one liveness request, and which method it was */
  ping: { ms: number; method: 'ping' | 'server/discover' };
}

export type OpName = keyof OpParams;

/** List params: no cursor on the first page, the opaque cursor after */
function cursorParams(cursor: string | undefined): { cursor?: string } {
  return cursor === undefined ? {} : { cursor };
}

const OPS: { [K in OpName]: (client: Client, params: OpParams[K]) => Promise<OpResults[K]> } = {
  summary: async (client) => ({
    era: eraOf(client.getNegotiatedProtocolVersion()),
    protocolVersion: client.getNegotiatedProtocolVersion(),
    serverInfo: client.getServerVersion(),
    capabilities: client.getServerCapabilities(),
  }),
  // Each page is its own request, so the walk (and its guards) is ours, not the SDK's
  // auto-aggregation, which also hides a missing capability behind an empty list
  listResources: (client) =>
    walkPages(async (cursor) => {
      const page = await client.request({ method: 'resources/list', params: cursorParams(cursor) });
      return { items: page.resources, nextCursor: page.nextCursor };
    }),
  listResourceTemplates: (client) =>
    walkPages(async (cursor) => {
      const page = await client.request({
        method: 'resources/templates/list',
        params: cursorParams(cursor),
      });
      return { items: page.resourceTemplates, nextCursor: page.nextCursor };
    }),
  listPrompts: (client) =>
    walkPages(async (cursor) => {
      const page = await client.request({ method: 'prompts/list', params: cursorParams(cursor) });
      return { items: page.prompts, nextCursor: page.nextCursor };
    }),
  getPrompt: (client, params) => client.getPrompt(params, { timeout: getTimeoutMs() }),
  complete: (client, params) => client.complete(params, { timeout: getTimeoutMs() }),
  // 2026-07-28 removed ping; server/discover (which servers MUST implement) is the probe
  ping: async (client) => {
    const method =
      eraOf(client.getNegotiatedProtocolVersion()) === 'modern' ? 'server/discover' : 'ping';
    const start = performance.now();
    if (method === 'ping') await client.ping({ timeout: getTimeoutMs() });
    else await client.discover({ timeout: getTimeoutMs() });
    return { ms: performance.now() - start, method };
  },
};

export const OP_NAMES = Object.keys(OPS) as OpName[];

export function isOpName(name: unknown): name is OpName {
  return typeof name === 'string' && Object.hasOwn(OPS, name);
}

/** Run one primitive operation on a connected client */
export function runOp<K extends OpName>(
  client: Client,
  op: K,
  params: OpParams[K]
): Promise<OpResults[K]> {
  return OPS[op](client, params);
}

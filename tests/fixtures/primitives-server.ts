/**
 * Minimal stdio MCP server (legacy era, 2025-11-25) serving every server primitive the
 * CLI's docker-style commands reach: paginated resources, templates and prompts,
 * completion, logging and resource subscriptions.
 *
 * Flags: `--bare` advertises tools only; `--no-subscribe` advertises resources without
 * `subscribe`; `--modern` speaks only revision 2026-07-28 (server/discover, per-request
 * `_meta`, `resultType`, subscriptions/listen; no initialize, ping, logging/setLevel or
 * resources/subscribe). Without `--modern` it is a legacy (2025-11-25) server and answers
 * server/discover with -32601, as one does. `--touch` lists one tool, `touch { uri }`, and
 * stops the canned updates: a resource then changes only when touched, and only its current
 * subscribers (resources/subscribe, or an open subscriptions/listen) hear it, which lets a
 * test check silence as well as delivery. With PRIMITIVES_LOG=<file>, every request is appended there as a JSON line,
 * so tests can prove what the CLI did (and did not) send.
 */

import { appendFileSync } from 'node:fs';

import {
  BLOB_BYTES,
  COMPLETIONS,
  LOG_MESSAGES,
  PROMPTS,
  RESOURCES,
  TEMPLATES,
} from './primitives-data';

const bare = process.argv.includes('--bare');
const subscribe = !process.argv.includes('--no-subscribe');
const modern = process.argv.includes('--modern');
const touch = process.argv.includes('--touch');
/** --touch: URIs subscribed with resources/subscribe (legacy) */
const subscribed = new Set<string>();
/** --touch: open subscriptions/listen streams, by request id, and the URIs each honored */
const listens = new Map<string, string[]>();
const TOUCH_TOOL = {
  name: 'touch',
  description: 'Change a resource, notifying its subscribers',
  inputSchema: { type: 'object', properties: { uri: { type: 'string' } }, required: ['uri'] },
};

/** --touch: change `uri` and tell whoever is listening, the way the era says */
function touched(id: unknown, uri: unknown): void {
  if (typeof uri !== 'string' || !RESOURCES.some((r) => r.uri === uri)) {
    return reply(id, {
      content: [{ type: 'text', text: `no resource ${String(uri)}` }],
      isError: true,
    });
  }
  if (subscribed.has(uri)) notify('notifications/resources/updated', { uri });
  for (const [request, uris] of listens) {
    if (uris.includes(uri)) {
      notify('notifications/resources/updated', {
        _meta: { 'io.modelcontextprotocol/subscriptionId': JSON.parse(request) },
        uri,
      });
    }
  }
  reply(id, { content: [{ type: 'text', text: `touched ${uri}` }] });
}
const MODERN = '2026-07-28';
/** Methods 2026-07-28 removed (changelog items 2, 4, 5) */
const LEGACY_ONLY = [
  'initialize',
  'ping',
  'logging/setLevel',
  'resources/subscribe',
  'resources/unsubscribe',
];
const META_VERSION = 'io.modelcontextprotocol/protocolVersion';
const PAGE_SIZE = 2;
const LEVELS = ['debug', 'info', 'notice', 'warning', 'error', 'critical', 'alert', 'emergency'];
const logFile = process.env.PRIMITIVES_LOG;

function send(message: unknown): void {
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...(message as object) })}\n`);
}

function reply(id: unknown, result: unknown): void {
  // Modern results carry resultType; the cacheable ones (discover, the lists, resources/read)
  // also need ttlMs and cacheScope, which other results may carry harmlessly
  send({
    id,
    result: modern
      ? { resultType: 'complete', ttlMs: 0, cacheScope: 'public', ...(result as object) }
      : result,
  });
}

function fail(id: unknown, code: number, message: string): void {
  send({ id, error: { code, message } });
}

function notify(method: string, params: unknown): void {
  send({ method, params });
}

/** One page of `items` under `key`, with an opaque `p<n>` cursor */
function page(id: unknown, key: string, items: unknown[], cursor: unknown): void {
  let start = 0;
  if (cursor !== undefined) {
    const match = typeof cursor === 'string' ? /^p(\d+)$/.exec(cursor) : null;
    if (!match) return fail(id, -32602, `Invalid cursor: ${String(cursor)}`);
    start = Number(match[1]);
  }
  const end = start + PAGE_SIZE;
  reply(id, {
    [key]: items.slice(start, end),
    ...(end < items.length && { nextCursor: `p${end}` }),
  });
}

function readResource(id: unknown, uri: unknown): void {
  const resource = RESOURCES.find((r) => r.uri === uri);
  // 2026-07-28 moved resource-not-found from -32002 to -32602 (changelog item 6)
  if (!resource) return fail(id, modern ? -32602 : -32002, `Resource not found: ${String(uri)}`);
  if (resource.mimeType === 'image/png') {
    return reply(id, {
      contents: [{ uri, mimeType: 'image/png', blob: Buffer.from(BLOB_BYTES).toString('base64') }],
    });
  }
  reply(id, { contents: [{ uri, mimeType: resource.mimeType, text: `text of ${resource.name}` }] });
}

function getPrompt(id: unknown, params: Record<string, unknown> | undefined): void {
  const prompt = PROMPTS.find((p) => p.name === params?.name);
  if (!prompt) return fail(id, -32602, `Invalid prompt name: ${String(params?.name)}`);
  const args = (params?.arguments ?? {}) as Record<string, unknown>;
  const missing = (prompt.arguments ?? []).filter((a) => a.required && args[a.name] === undefined);
  if (missing.length > 0) {
    return fail(id, -32602, `Missing required arguments: ${missing.map((a) => a.name).join(', ')}`);
  }
  if (Object.values(args).some((value) => typeof value !== 'string')) {
    return fail(id, -32602, 'Prompt arguments must be strings');
  }
  if (prompt.name === 'greet') {
    return reply(id, {
      description: prompt.description,
      messages: [
        { role: 'user', content: { type: 'text', text: 'Say hello.' } },
        {
          role: 'user',
          content: {
            type: 'image',
            mimeType: 'image/png',
            data: Buffer.from(BLOB_BYTES).toString('base64'),
          },
        },
        {
          role: 'user',
          content: {
            type: 'resource',
            resource: { uri: 'note://one', mimeType: 'text/plain', text: 'text of one' },
          },
        },
      ],
    });
  }
  const style = args.style ? ` (${String(args.style)})` : '';
  reply(id, {
    messages: [
      {
        role: 'user',
        content: { type: 'text', text: `Review this ${String(args.lang)} code${style}` },
      },
      { role: 'assistant', content: { type: 'text', text: 'Send the code.' } },
    ],
  });
}

function complete(id: unknown, params: Record<string, unknown> | undefined): void {
  const ref = params?.ref as { type?: string; name?: string; uri?: string } | undefined;
  const argument = params?.argument as { name?: string; value?: string } | undefined;
  const context = (params?.context as { arguments?: Record<string, string> } | undefined)
    ?.arguments;
  const key =
    ref?.type === 'ref/prompt'
      ? `prompt:${ref.name}:${argument?.name}`
      : ref?.type === 'ref/resource'
        ? `resource:${ref.uri}:${argument?.name}`
        : undefined;
  const pool =
    key === 'prompt:review:style' && context?.lang === 'ts'
      ? ['strict', 'loose']
      : key
        ? COMPLETIONS[key]
        : undefined;
  if (!pool) return fail(id, -32602, `Unknown reference: ${JSON.stringify(ref)}`);
  const values = pool.filter((value) => value.startsWith(argument?.value ?? ''));
  reply(id, { completion: { values, total: values.length, hasMore: false } });
}

function setLevel(id: unknown, level: unknown): void {
  const min = LEVELS.indexOf(String(level));
  if (min === -1) return fail(id, -32602, `Invalid log level: ${String(level)}`);
  reply(id, {});
  setTimeout(() => {
    for (const message of LOG_MESSAGES) {
      if (LEVELS.indexOf(message.level) >= min) notify('notifications/message', message);
    }
  }, 20);
}

/** subscriptions/listen: acknowledge the URIs this server has, then two updates for each */
function listen(id: unknown, params: Record<string, unknown> | undefined): void {
  const filter = (params?.notifications ?? {}) as { resourceSubscriptions?: string[] };
  const honored = (filter.resourceSubscriptions ?? []).filter((uri) =>
    RESOURCES.some((r) => r.uri === uri)
  );
  const tag = { 'io.modelcontextprotocol/subscriptionId': id };
  notify('notifications/subscriptions/acknowledged', {
    _meta: tag,
    notifications: { resourceSubscriptions: honored },
  });
  if (touch) {
    listens.set(JSON.stringify(id), honored);
    return;
  }
  for (const delay of [30, 60]) {
    setTimeout(() => {
      for (const uri of honored) notify('notifications/resources/updated', { _meta: tag, uri });
    }, delay);
  }
}

function capabilities(): Record<string, unknown> {
  if (bare) return { tools: {} };
  return {
    tools: {},
    resources: subscribe ? { subscribe: true, listChanged: true } : { listChanged: true },
    prompts: { listChanged: true },
    completions: {},
    logging: {},
  };
}

function handle(message: { id: unknown; method: string; params?: Record<string, unknown> }): void {
  const { id, method, params } = message;
  // A daemon can outlive the test that set PRIMITIVES_LOG; never die over a missing log
  if (logFile) {
    try {
      appendFileSync(logFile, `${JSON.stringify({ method, params })}\n`);
    } catch {}
  }
  if (bare && !['initialize', 'ping', 'tools/list', 'server/discover'].includes(method)) {
    return fail(id, -32601, 'Method not found');
  }
  if (modern) {
    if (LEGACY_ONLY.includes(method)) return fail(id, -32601, 'Method not found');
    if ((params?.['_meta'] as Record<string, unknown> | undefined)?.[META_VERSION] !== MODERN) {
      return fail(id, -32602, `Missing or unsupported _meta ${META_VERSION}`);
    }
  }
  switch (method) {
    case 'server/discover':
      if (!modern) return fail(id, -32601, 'Method not found');
      return reply(id, {
        supportedVersions: [MODERN],
        capabilities: capabilities(),
        _meta: {
          'io.modelcontextprotocol/serverInfo': { name: 'primitives-fixture', version: '1.0.0' },
        },
      });
    case 'subscriptions/listen':
      if (!modern) return fail(id, -32601, 'Method not found');
      return listen(id, params);
    case 'initialize':
      return reply(id, {
        protocolVersion: params?.protocolVersion,
        capabilities: capabilities(),
        serverInfo: { name: 'primitives-fixture', version: '1.0.0' },
      });
    case 'ping':
      return reply(id, {});
    case 'tools/list':
      return reply(id, { tools: touch ? [TOUCH_TOOL] : [] });
    case 'tools/call':
      if (touch && params?.name === 'touch') {
        return touched(id, (params.arguments as Record<string, unknown> | undefined)?.uri);
      }
      return fail(id, -32602, `Unknown tool: ${String(params?.name)}`);
    case 'resources/list':
      return page(id, 'resources', RESOURCES, params?.cursor);
    case 'resources/templates/list':
      return page(id, 'resourceTemplates', TEMPLATES, params?.cursor);
    case 'resources/read':
      return readResource(id, params?.uri);
    case 'prompts/list':
      return page(id, 'prompts', PROMPTS, params?.cursor);
    case 'prompts/get':
      return getPrompt(id, params);
    case 'completion/complete':
      return complete(id, params);
    case 'logging/setLevel':
      return setLevel(id, params?.level);
    case 'resources/subscribe':
      if (!subscribe) return fail(id, -32601, 'Method not found');
      reply(id, {});
      if (touch) {
        subscribed.add(String(params?.uri));
        return;
      }
      setTimeout(() => notify('notifications/resources/updated', { uri: params?.uri }), 30);
      setTimeout(() => notify('notifications/resources/updated', { uri: params?.uri }), 60);
      return;
    case 'resources/unsubscribe':
      subscribed.delete(String(params?.uri));
      return reply(id, {});
    default:
      return fail(id, -32601, 'Method not found');
  }
}

let buffered = '';
for await (const chunk of Bun.stdin.stream().pipeThrough(new TextDecoderStream())) {
  buffered += chunk;
  const lines = buffered.split('\n');
  buffered = lines.pop() ?? '';

  for (const line of lines) {
    if (!line.trim()) continue;
    const message = JSON.parse(line);
    if (message.id === undefined) {
      // A cancelled listen stops hearing touches (2026-07-28 closes a listen this way)
      if (message.method === 'notifications/cancelled') {
        listens.delete(JSON.stringify(message.params?.requestId));
      }
      if (logFile && message.method === 'notifications/cancelled') {
        try {
          appendFileSync(
            logFile,
            `${JSON.stringify({ method: message.method, params: message.params })}\n`
          );
        } catch {}
      }
      continue;
    }
    handle(message);
  }
}

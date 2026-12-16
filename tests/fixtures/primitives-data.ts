/**
 * Data the primitives fixture server serves, shared with the tests that check it
 */

export const RESOURCES = [
  { uri: 'note://one', name: 'one', mimeType: 'text/plain' },
  { uri: 'note://two', name: 'two', title: 'Second note', mimeType: 'text/plain', size: 11 },
  { uri: 'img://dot.png', name: 'dot', mimeType: 'image/png', size: 4 },
  { uri: 'note://three', name: 'three', description: 'Third\nnote', mimeType: 'text/plain' },
  { uri: 'note://four', name: 'four', mimeType: 'text/plain' },
];

export const TEMPLATES = [
  { uriTemplate: 'note://{name}', name: 'note', mimeType: 'text/plain' },
  { uriTemplate: 'log://{day}/{+path}', name: 'log', description: 'Log lines' },
  { uriTemplate: 'img://{file}', name: 'image', mimeType: 'image/png' },
];

export const PROMPTS = [
  { name: 'greet', description: 'Say hello' },
  {
    name: 'review',
    title: 'Code review',
    description: 'Review code in a language',
    arguments: [
      { name: 'lang', description: 'Language', required: true },
      { name: 'style', description: 'Review style' },
    ],
  },
  {
    name: 'summarize',
    description: 'Summarize a topic',
    arguments: [{ name: 'topic', required: true }],
  },
];

/** The PNG signature: four bytes of a blob */
export const BLOB_BYTES = [0x89, 0x50, 0x4e, 0x47];

export const COMPLETIONS: Record<string, string[]> = {
  'prompt:review:lang': ['ts', 'tsx', 'python', 'pytorch', 'rust'],
  'resource:note://{name}:name': ['one', 'two', 'three', 'four'],
};

export const LOG_MESSAGES = [
  { level: 'debug', logger: 'db', data: 'connecting' },
  { level: 'info', data: { event: 'ready', port: 1 } },
  { level: 'warning', logger: 'db', data: 'slow query' },
  { level: 'error', logger: 'db', data: 'lost connection' },
];

/**
 * Hide secrets in server configs before they are printed (inspect, --format)
 */

import { type ServerConfig, isHttpServer } from './config.js';

export const REDACTED = '<redacted>';
/** URL-safe placeholder, so a redacted URL stays readable */
const URL_REDACTED = 'REDACTED';

/**
 * Flags whose value is a secret: --api-key, --token, --password, --client-secret, -k,
 * and --header/-H (`mcp-remote --header "Authorization: Bearer X"`)
 */
const SECRET_FLAG =
  /^(-{1,2}[\w.-]*(key|token|secret|passw(or)?d|pwd|auth|credential|bearer)[\w.-]*|--header|-H|-k)$/i;

/** `Authorization: X`, `Bearer X` or `Basic X` anywhere in a value: keep the label, hide the rest */
const INLINE_SECRET = /\b(authorization\s*:\s*|bearer\s+|basic\s+)\S.*$/i;

/** Hide credentials written inline in free text (an arg, a server's stderr) */
export function redactText(text: string): string {
  return text
    .split('\n')
    .map((line) => line.replace(INLINE_SECRET, (_, label: string) => `${label}${REDACTED}`))
    .join('\n');
}

/** Replace every value in a map, keeping the keys */
function hideValues(values: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.keys(values).map((key) => [key, REDACTED]));
}

/** Hide userinfo and query values in a URL; non-URLs are returned unchanged */
export function redactUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return value;
  }
  if (!url.username && !url.password && !url.search) return value;
  if (url.username) url.username = URL_REDACTED;
  if (url.password) url.password = URL_REDACTED;
  if (url.search) {
    url.search = [...url.searchParams.keys()]
      .map((key) => `${encodeURIComponent(key)}=${URL_REDACTED}`)
      .join('&');
  }
  return url.toString();
}

/** Hide values of secret-looking flags (`--token x`, `--api-key=x`) and URL secrets */
export function redactArgs(args: string[]): string[] {
  const result: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    const eq = arg.indexOf('=');
    if (arg.startsWith('-') && eq > 0 && SECRET_FLAG.test(arg.slice(0, eq))) {
      result.push(`${arg.slice(0, eq + 1)}${REDACTED}`);
    } else if (SECRET_FLAG.test(arg) && i + 1 < args.length && !args[i + 1].startsWith('-')) {
      result.push(arg, REDACTED);
      i++;
    } else {
      result.push(redactText(redactUrl(arg)));
    }
  }
  return result;
}

/** A server config with secrets hidden, for display */
export function redactConfig(server: ServerConfig, showSecrets = false): ServerConfig {
  if (showSecrets) return server;
  if (isHttpServer(server)) {
    const redacted = { ...server, url: redactUrl(server.url) };
    if (server.headers) redacted.headers = hideValues(server.headers);
    return redacted;
  }
  const redacted = { ...server };
  if (server.args) redacted.args = redactArgs(server.args);
  if (server.env) redacted.env = hideValues(server.env);
  return redacted;
}

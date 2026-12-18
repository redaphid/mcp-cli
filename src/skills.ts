/**
 * MCP Skills extension (SEP-2640) operations on a connected client
 */

import type { Client } from '@modelcontextprotocol/client';
import {
  type InvalidSkillEntry,
  type Skill,
  SkillVerificationError,
  type SkillVerificationReason,
  SkillsClient,
} from '@modelcontextprotocol/client/ext/skills';

export type { Skill };

/** The scheme every skill URI uses */
export const SKILL_SCHEME = 'skill://';

/**
 * Where a listed skill lives. SEP-2640 listings are flat today, so most skills are on the
 * server's global shelf. A board-scoped entry names the board it was written on, either in
 * its URI (`skill://board/<name>/SKILL.md`) or in a `board`, `scope` or `parent` field.
 */
export type SkillLocation = { scope: 'server' } | { scope: 'board'; board: string };

export interface SkillCatalog {
  supported: boolean;
  skills: Skill[];
  invalid: InvalidSkillEntry[];
}

export type SkillLookup = { supported: false } | { supported: true; skill: Skill };

/** One read file; `blob` is base64 and set only when the server sent binary content */
export interface FileContent {
  uri: string;
  mimeType?: string;
  text?: string;
  blob?: string;
}

export interface SkillFileContent extends FileContent {
  verified: boolean;
}

/** Serializable form of a SkillVerificationError, for the daemon socket */
export interface SkillVerificationDetails {
  reason: string;
  uri: string;
  differences: readonly string[];
}

/**
 * Every listed skill, walking all pages. Unsupported servers return without a request.
 */
export async function listSkills(client: Client): Promise<SkillCatalog> {
  const skills = new SkillsClient(client, { skipInvalid: true });
  if (!skills.supported) {
    return { supported: false, skills: [], invalid: [] };
  }

  const { skills: entries, invalid } = await skills.list();
  return { supported: true, skills: entries, invalid };
}

/**
 * One skill by its SKILL.md URI, listed or not
 */
export async function getSkill(client: Client, uri: string): Promise<SkillLookup> {
  const skills = new SkillsClient(client);
  if (!skills.supported) {
    return { supported: false };
  }

  const { skill } = await skills.get(uri);
  return { supported: true, skill };
}

/**
 * Read one file of a skill, verified against the skill entry
 *
 * @param ref - path relative to the skill root; defaults to SKILL.md
 * @throws SkillVerificationError when size, digest, frontmatter or listing checks fail
 */
export async function readSkillFile(
  client: Client,
  skill: Skill,
  ref?: string
): Promise<SkillFileContent> {
  const file = await new SkillsClient(client).read(skill, ref);

  return {
    uri: file.uri,
    mimeType: file.mimeType,
    ...(file.text === undefined
      ? { blob: Buffer.from(file.bytes).toString('base64') }
      : { text: file.text }),
    verified: file.verified,
  };
}

/**
 * Raw resources/read, unverified
 */
export async function readResource(client: Client, uri: string): Promise<FileContent[]> {
  const { contents } = await client.readResource({ uri });

  return contents.map((content) => ({
    uri: content.uri,
    mimeType: content.mimeType,
    ...('text' in content ? { text: content.text } : { blob: content.blob }),
  }));
}

export function isSkillVerificationError(error: unknown): error is SkillVerificationError {
  return error instanceof SkillVerificationError;
}

// ============================================================================
// Board scoping
// ============================================================================

/** The board segment a scoped URI carries: `skill://board/<board>/…` */
const BOARD_SEGMENT = 'board';

/** A skill entry may carry extra keys; the SDK schema keeps unknown fields */
type LooseSkill = Skill & {
  board?: unknown;
  scope?: unknown;
  parent?: unknown;
};

function asNonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

/** A `scope` may be a bare board name or an object naming one */
function boardFromScope(scope: unknown): string | undefined {
  const bare = asNonEmptyString(scope);
  if (bare) return bare.replace(/^board[:/]/, '');
  if (scope && typeof scope === 'object') {
    const record = scope as Record<string, unknown>;
    return asNonEmptyString(record.board) ?? asNonEmptyString(record.name);
  }
  return undefined;
}

/** The board in `skill://board/<board>/…`, or undefined for a flat server-global URI */
function boardFromUri(uri: string): string | undefined {
  if (!uri.startsWith(SKILL_SCHEME)) return undefined;
  const [first, second] = uri
    .slice(SKILL_SCHEME.length)
    .split('/')
    .filter((segment) => segment.length > 0);
  return first === BOARD_SEGMENT && second ? second : undefined;
}

/**
 * Which shelf a listed skill belongs to. An explicit `board`/`scope`/`parent` field wins
 * over the URI, so a server can scope a flat-looking URI without changing it.
 */
export function skillLocation(skill: Skill): SkillLocation {
  const entry = skill as LooseSkill;
  const board =
    asNonEmptyString(entry.board) ??
    boardFromScope(entry.scope) ??
    asNonEmptyString(entry.parent) ??
    boardFromUri(skill.uri);
  return board ? { scope: 'board', board } : { scope: 'server' };
}

/** The board name, or undefined when the skill is on the server's global shelf */
export function skillBoard(skill: Skill): string | undefined {
  const location = skillLocation(skill);
  return location.scope === 'board' ? location.board : undefined;
}

/** How a skill is named on the CLI: `board/name` when board-scoped, else just the name */
export function skillRef(skill: Skill): string {
  const board = skillBoard(skill);
  return board ? `${board}/${skill.frontmatter.name}` : skill.frontmatter.name;
}

/**
 * Whether a CLI reference (`name`, `board/name`, or a SKILL.md URI) points at this skill.
 * A ref containing `://` is only ever a URI match.
 */
export function matchesSkillRef(skill: Skill, ref: string): boolean {
  if (ref.includes('://')) return skill.uri === ref;
  if (ref === skill.frontmatter.name || ref === skillRef(skill)) return true;
  const board = skillBoard(skill);
  return board !== undefined && ref === `${BOARD_SEGMENT}/${board}/${skill.frontmatter.name}`;
}

// ============================================================================
// Cold-path search
// ============================================================================

/** One ranked skill; `field` is where the query first hit */
export interface SkillMatch {
  skill: Skill;
  score: number;
  field: 'name' | 'description';
}

/** Substring hit in a description is weak evidence, so it scores below any name hit */
const DESCRIPTION_SCORE = 20;

function nameScore(name: string, query: string): number | undefined {
  if (name === query) return 100;
  if (name.startsWith(query)) return 80;
  if (name.includes(query)) return 60;
  const onBoundary = name
    .split(/[^a-z0-9]+/i)
    .some((word) => word.length > 0 && word.startsWith(query));
  return onBoundary ? 50 : undefined;
}

/**
 * Rank skills by a case-insensitive substring match on name then description. Pure and
 * cheap: it reads only the listing, so it never fetches a skill body. Ties break by
 * `board/name` so the order is stable.
 */
export function searchSkills(skills: Skill[], query: string): SkillMatch[] {
  const needle = query.trim().toLowerCase();
  if (needle.length === 0) return [];

  const matches: SkillMatch[] = [];
  for (const skill of skills) {
    const name = skill.frontmatter.name.toLowerCase();
    const score = nameScore(name, needle);
    if (score !== undefined) {
      matches.push({ skill, score, field: 'name' });
      continue;
    }
    if (skill.frontmatter.description.toLowerCase().includes(needle)) {
      matches.push({ skill, score: DESCRIPTION_SCORE, field: 'description' });
    }
  }

  return matches.toSorted(
    (a, b) => b.score - a.score || skillRef(a.skill).localeCompare(skillRef(b.skill))
  );
}

export function toVerificationDetails(error: SkillVerificationError): SkillVerificationDetails {
  return { reason: error.reason, uri: error.uri, differences: error.differences };
}

export function fromVerificationDetails(
  message: string,
  details: SkillVerificationDetails
): SkillVerificationError {
  return new SkillVerificationError(
    details.reason as SkillVerificationReason,
    details.uri,
    message,
    details.differences
  );
}

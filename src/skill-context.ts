/**
 * Context-cost planner for skill retrieval arms. Pure and transport-free: it walks a
 * flat listing and reports which skills a model would read and how many bytes their index
 * costs. No connection, no CLI wiring, so the eval harness can race arms on one frozen set.
 */

import { formatSkillEntry } from './output.js';
import { type Skill, searchSkills, skillBoard } from './skills.js';

/** A board's live shelf holds at most this many skills; curators withdraw to make room */
export const SHELF_CAP = 16;

/** Top-k for the search arm; matches the eval harness's nDCG@10 and recall@10 */
export const DEFAULT_SEARCH_LIMIT = 10;

/**
 * Scale references quoted by the eval-harness board skill, in bytes. Fixtures reproduce
 * these magnitudes; they are not a promise of exact parity.
 */
export const EVAL_REFERENCE_BYTES = {
  /** listing 157 boards */
  boardList: 24 * 1024,
  /** one board's shelf */
  boardShelf: Math.round(1.2 * 1024),
  /** every card in context */
  everyCard: 300 * 1024,
} as const;

/** Which retrieval arm to cost */
export type RetrievalStrategy =
  | { kind: 'flat' }
  | { kind: 'board'; board: string }
  | { kind: 'search'; query: string; limit?: number };

export interface SkillContextPlan {
  strategy: RetrievalStrategy['kind'];
  /** Skills whose index entries the model reads, in listing or rank order */
  candidates: Skill[];
  /** UTF-8 bytes of those entries, rendered the way `skill ls` prints them */
  indexBytes: number;
}

export interface IndexOptions {
  /** Include the `(N files, X KB)` suffix that `skill ls <server>` prints */
  withFiles?: boolean;
}

/**
 * Bytes of the index a model reads for exactly this set of skills. Renders each entry
 * with `formatSkillEntry`, so the estimate tracks the printed listing rather than a guess.
 */
export function estimateIndexBytes(skills: Skill[], options: IndexOptions = {}): number {
  const withFiles = options.withFiles ?? false;
  const rendered = skills.map((skill) => formatSkillEntry(skill, withFiles, false)).join('\n');
  return Buffer.byteLength(rendered, 'utf8');
}

/** Server-global skills: the shared library every board's reader also sees */
export function librarySkills(skills: Skill[]): Skill[] {
  return skills.filter((skill) => skillBoard(skill) === undefined);
}

/** One board's live shelf, in listing order and capped at `SHELF_CAP` */
export function boardShelf(skills: Skill[], board: string): Skill[] {
  return skills.filter((skill) => skillBoard(skill) === board).slice(0, SHELF_CAP);
}

/**
 * Plan one retrieval arm over a flat listing.
 *
 * `flat` reads every skill, `board` reads the open board's shelf plus the library, and
 * `search` reads only the top-k hits from `searchSkills`.
 */
export function planSkillContext(skills: Skill[], strategy: RetrievalStrategy): SkillContextPlan {
  switch (strategy.kind) {
    case 'flat':
      return plan('flat', skills);
    case 'board':
      return plan('board', [...boardShelf(skills, strategy.board), ...librarySkills(skills)]);
    case 'search': {
      const limit = strategy.limit ?? DEFAULT_SEARCH_LIMIT;
      const hits = searchSkills(skills, strategy.query)
        .slice(0, limit)
        .map((match) => match.skill);
      return plan('search', hits);
    }
  }
}

function plan(strategy: RetrievalStrategy['kind'], candidates: Skill[]): SkillContextPlan {
  return { strategy, candidates, indexBytes: estimateIndexBytes(candidates) };
}

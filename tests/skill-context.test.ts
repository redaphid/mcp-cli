/**
 * Unit tests for the pure skill-context planner: candidate sets, index cost and the
 * shelf cap. Costs are asserted against the eval-harness scale references.
 */

import { describe, expect, test } from 'bun:test';

import {
  DEFAULT_SEARCH_LIMIT,
  EVAL_REFERENCE_BYTES,
  SHELF_CAP,
  estimateIndexBytes,
  planSkillContext,
} from '../src/skill-context.js';
import type { Skill } from '../src/skills.js';

function entry(name: string, description: string, board?: string): Skill {
  return {
    uri: board ? `skill://board/${board}/${name}/SKILL.md` : `skill://${name}/SKILL.md`,
    frontmatter: { name, description },
    resources: [],
  } as Skill;
}

/** `count` skills on one board, in listing order */
function shelf(board: string, count: number): Skill[] {
  return Array.from({ length: count }, (_, i) =>
    entry(`skill-${i}`, `Retrieval contract number ${i} for ranking skills cheaply`, board)
  );
}

const LIBRARY = entry('mcp-cli', 'Interface for MCP servers through the docker-style mcp command');

describe('planSkillContext', () => {
  const listing = [...shelf('mcp-cli', 3), ...shelf('other', 2), LIBRARY];

  test('flat reads every skill', () => {
    const plan = planSkillContext(listing, { kind: 'flat' });
    expect(plan.strategy).toBe('flat');
    expect(plan.candidates).toEqual(listing);
  });

  test('board reads the open board plus the library, not other boards', () => {
    const plan = planSkillContext(listing, { kind: 'board', board: 'mcp-cli' });
    expect(plan.candidates.map((s) => s.frontmatter.name)).toEqual([
      'skill-0',
      'skill-1',
      'skill-2',
      'mcp-cli',
    ]);
  });

  test('search reads only the top-k ranked hits', () => {
    const ranked = planSkillContext(listing, { kind: 'search', query: 'mcp' });
    expect(ranked.candidates.map((s) => s.frontmatter.name)).toEqual(['mcp-cli']);
    expect(ranked.candidates.length).toBeLessThanOrEqual(DEFAULT_SEARCH_LIMIT);
  });

  test('search honours an explicit limit', () => {
    const plan = planSkillContext(listing, { kind: 'search', query: 'skill', limit: 2 });
    expect(plan.candidates).toHaveLength(2);
  });

  test('a shelf holds at most SHELF_CAP board skills', () => {
    const crowded = [...shelf('mcp-cli', SHELF_CAP + 4), LIBRARY];
    const plan = planSkillContext(crowded, { kind: 'board', board: 'mcp-cli' });
    const boardCandidates = plan.candidates.filter((s) => s.frontmatter.name !== 'mcp-cli');
    expect(SHELF_CAP).toBe(16);
    expect(boardCandidates).toHaveLength(SHELF_CAP);
    expect(plan.candidates.at(-1)?.frontmatter.name).toBe('mcp-cli');
  });
});

describe('cost ordering', () => {
  // 157 boards of 16 skills, matching the eval-harness fleet scale
  const fleet = Array.from({ length: 157 }, (_, b) => shelf(`board-${b}`, 16)).flat();
  const board = planSkillContext(fleet, { kind: 'board', board: 'board-0' });
  const flat = planSkillContext(fleet, { kind: 'flat' });
  const search = planSkillContext(fleet, { kind: 'search', query: 'retrieval contract number 7' });

  test('flat costs at least board, which costs at least search', () => {
    expect(flat.indexBytes).toBeGreaterThanOrEqual(board.indexBytes);
    expect(board.indexBytes).toBeGreaterThanOrEqual(search.indexBytes);
  });

  test('a board shelf lands near the ~1.2 KB eval reference', () => {
    expect(board.indexBytes).toBeGreaterThan(EVAL_REFERENCE_BYTES.boardShelf / 2);
    expect(board.indexBytes).toBeLessThan(EVAL_REFERENCE_BYTES.boardShelf * 3);
  });

  test('every card in context lands near the ~300 KB eval reference', () => {
    expect(flat.indexBytes).toBeGreaterThan(EVAL_REFERENCE_BYTES.everyCard / 2);
    expect(flat.indexBytes).toBeLessThan(EVAL_REFERENCE_BYTES.everyCard * 2);
  });

  test('the ~24 KB board list sits between a shelf and every card', () => {
    expect(board.indexBytes).toBeLessThan(EVAL_REFERENCE_BYTES.boardList);
    expect(flat.indexBytes).toBeGreaterThan(EVAL_REFERENCE_BYTES.boardList);
  });
});

describe('estimateIndexBytes', () => {
  test('counts the two-line listing shape skill ls prints', () => {
    const rendered = '  • mcp-cli - Interface for MCP servers\n    skill://mcp-cli/SKILL.md';
    expect(estimateIndexBytes([entry('mcp-cli', 'Interface for MCP servers')])).toBe(
      Buffer.byteLength(rendered, 'utf8')
    );
  });

  test('withFiles adds the resource suffix', () => {
    const skill = {
      ...entry('alpha', 'Alpha'),
      resources: [{ uri: 'skill://alpha/SKILL.md', digest: 'sha256:x', size: 300 }],
    } as Skill;
    expect(estimateIndexBytes([skill], { withFiles: true })).toBeGreaterThan(
      estimateIndexBytes([skill])
    );
  });

  test('an empty shelf costs nothing', () => {
    expect(estimateIndexBytes([])).toBe(0);
  });
});

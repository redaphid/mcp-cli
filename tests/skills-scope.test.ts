/**
 * Unit tests for board-scoping and cold-path ranking in src/skills.ts
 */

import { describe, expect, test } from 'bun:test';

import type { Skill } from '../src/skills.js';
import {
  matchesSkillRef,
  searchSkills,
  skillBoard,
  skillLocation,
  skillRef,
} from '../src/skills.js';

function skill(
  name: string,
  description: string,
  uri = `skill://${name}/SKILL.md`,
  extra: Record<string, unknown> = {}
): Skill {
  return {
    uri,
    frontmatter: { name, description },
    resources: [],
    ...extra,
  } as Skill;
}

describe('skillLocation', () => {
  test('a flat URI stays server-global', () => {
    expect(skillLocation(skill('alpha', 'Alpha', 'skill://alpha/SKILL.md'))).toEqual({
      scope: 'server',
    });
    expect(skillBoard(skill('alpha', 'Alpha'))).toBeUndefined();
  });

  test('a board segment in the URI scopes the skill', () => {
    const scoped = skill(
      'retrieval-contract',
      'Ranking',
      'skill://board/mcp-cli/retrieval-contract/SKILL.md'
    );
    expect(skillLocation(scoped)).toEqual({ scope: 'board', board: 'mcp-cli' });
    expect(skillRef(scoped)).toBe('mcp-cli/retrieval-contract');
  });

  test('an explicit board field wins over a flat URI', () => {
    const scoped = skill('generator-contract', 'Shelf', 'skill://generator-contract/SKILL.md', {
      board: 'mcp-cli',
    });
    expect(skillLocation(scoped)).toEqual({ scope: 'board', board: 'mcp-cli' });
  });

  test('a scope string or object also scopes the skill', () => {
    expect(skillBoard(skill('a', 'A', 'skill://a/SKILL.md', { scope: 'board:mcp-cli' }))).toBe(
      'mcp-cli'
    );
    expect(skillBoard(skill('b', 'B', 'skill://b/SKILL.md', { scope: { board: 'other' } }))).toBe(
      'other'
    );
  });

  test('a parent field scopes the skill', () => {
    expect(skillBoard(skill('c', 'C', 'skill://c/SKILL.md', { parent: 'mcp-cli' }))).toBe(
      'mcp-cli'
    );
  });
});

describe('matchesSkillRef', () => {
  const flat = skill('alpha', 'Alpha');
  const scoped = skill('alpha', 'Alpha', 'skill://board/mcp-cli/alpha/SKILL.md');

  test('matches the bare name, board/name and URI', () => {
    expect(matchesSkillRef(flat, 'alpha')).toBe(true);
    expect(matchesSkillRef(scoped, 'alpha')).toBe(true);
    expect(matchesSkillRef(scoped, 'mcp-cli/alpha')).toBe(true);
    expect(matchesSkillRef(scoped, 'board/mcp-cli/alpha')).toBe(true);
    expect(matchesSkillRef(scoped, scoped.uri)).toBe(true);
  });

  test('does not match another board or a wrong URI', () => {
    expect(matchesSkillRef(scoped, 'other/alpha')).toBe(false);
    expect(matchesSkillRef(scoped, 'skill://alpha/SKILL.md')).toBe(false);
    expect(matchesSkillRef(flat, 'mcp-cli/alpha')).toBe(false);
  });
});

describe('searchSkills', () => {
  const skills = [
    skill('dynamic-skill', 'Skill with dynamic resources'),
    skill('alpha', 'Alpha skill for integration tests'),
    skill('alpha-guide', 'Writing an alpha-shaped guide'),
    skill('bad-digest', 'Skill whose alpha digest is wrong'),
  ];

  test('ranks an exact name above a prefix above a description hit', () => {
    const ranked = searchSkills(skills, 'alpha');
    expect(ranked.map((match) => match.skill.frontmatter.name)).toEqual([
      'alpha',
      'alpha-guide',
      'bad-digest',
    ]);
    expect(ranked[0].score).toBe(100);
    expect(ranked[1].score).toBe(80);
    expect(ranked[2]).toMatchObject({ field: 'description', score: 20 });
  });

  test('is case-insensitive and matches word starts', () => {
    expect(searchSkills(skills, 'DYNAMIC')[0].skill.frontmatter.name).toBe('dynamic-skill');
    expect(searchSkills(skills, 'guide')[0].field).toBe('name');
  });

  test('returns nothing for an empty or unmatched query', () => {
    expect(searchSkills(skills, '   ')).toEqual([]);
    expect(searchSkills(skills, 'zzz')).toEqual([]);
  });
});

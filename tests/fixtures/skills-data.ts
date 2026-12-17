/**
 * Shared skill content for the skills fixture server and its integration tests.
 */

export interface SkillFrontmatter {
  name: string;
  description: string;
}

export interface SkillResource {
  uri: string;
  digest: string;
  size: number;
}

export interface Skill {
  uri: string;
  frontmatter: SkillFrontmatter;
  resources: SkillResource[] | 'dynamic';
  /** A board-scoped entry may carry the board in a field instead of its URI */
  board?: string;
}

export function skillMd(name: string, description: string, body: string): string {
  return `---\nname: ${name}\ndescription: ${description}\n---\n\n${body}\n`;
}

function resource(uri: string, text: string): SkillResource {
  return {
    uri,
    digest: `sha256:${new Bun.CryptoHasher('sha256').update(text).digest('hex')}`,
    size: new TextEncoder().encode(text).byteLength,
  };
}

export const ALPHA_DESCRIPTION = 'Alpha skill for integration tests';
export const ALPHA_MD = skillMd('alpha', ALPHA_DESCRIPTION, '# Alpha\n\nSee references/guide.md.');
export const ALPHA_GUIDE = '# Alpha guide\n\nGuide content with unicode: café ✓\n';
export const ALPHA_SECRET = '# Secret\n\nThis file is served but never listed.\n';

export const BAD_DIGEST_DESCRIPTION = 'Skill whose digest is wrong';
export const BAD_DIGEST_MD = skillMd('bad-digest', BAD_DIGEST_DESCRIPTION, '# Bad digest');

export const BAD_FRONTMATTER_FILE_DESCRIPTION = 'Description in the file';
export const BAD_FRONTMATTER_ENTRY_DESCRIPTION = 'Description in the listing';
export const BAD_FRONTMATTER_MD = skillMd(
  'bad-frontmatter',
  BAD_FRONTMATTER_FILE_DESCRIPTION,
  '# Bad frontmatter'
);

export const DUPE_ONE_DESCRIPTION = 'First duplicate skill';
export const DUPE_ONE_MD = skillMd('dupe', DUPE_ONE_DESCRIPTION, '# Dupe one');
export const DUPE_TWO_DESCRIPTION = 'Second duplicate skill';
export const DUPE_TWO_MD = skillMd('dupe', DUPE_TWO_DESCRIPTION, '# Dupe two');

export const DYNAMIC_DESCRIPTION = 'Skill with dynamic resources';
export const DYNAMIC_MD = skillMd('dynamic-skill', DYNAMIC_DESCRIPTION, '# Dynamic');

export const HIDDEN_DESCRIPTION = 'Skill reachable only via skills/get';
export const HIDDEN_MD = skillMd('hidden', HIDDEN_DESCRIPTION, '# Hidden');

export const PLAIN_NOTE = 'hello world';

export const ALPHA_URI = 'skill://alpha/SKILL.md';
export const BAD_DIGEST_URI = 'skill://bad-digest/SKILL.md';
export const BAD_FRONTMATTER_URI = 'skill://bad-frontmatter/SKILL.md';
export const DUPE_ONE_URI = 'skill://one/dupe/SKILL.md';
export const DUPE_TWO_URI = 'skill://two/dupe/SKILL.md';
export const DYNAMIC_URI = 'skill://dynamic-skill/SKILL.md';
export const HIDDEN_URI = 'skill://hidden/SKILL.md';
export const ALPHA_GUIDE_URI = 'skill://alpha/references/guide.md';
export const ALPHA_SECRET_URI = 'skill://alpha/references/secret.md';

/** Served by resources/read for every uri (listed or not). */
export const FILES: Record<string, string> = {
  [ALPHA_URI]: ALPHA_MD,
  [ALPHA_GUIDE_URI]: ALPHA_GUIDE,
  [ALPHA_SECRET_URI]: ALPHA_SECRET,
  [BAD_DIGEST_URI]: BAD_DIGEST_MD,
  [BAD_FRONTMATTER_URI]: BAD_FRONTMATTER_MD,
  [DUPE_ONE_URI]: DUPE_ONE_MD,
  [DUPE_TWO_URI]: DUPE_TWO_MD,
  [DYNAMIC_URI]: DYNAMIC_MD,
  [HIDDEN_URI]: HIDDEN_MD,
};

/** Listed skills, in listing order (page size 2 => three pages). */
export const LISTED_SKILLS: Skill[] = [
  {
    uri: ALPHA_URI,
    frontmatter: { name: 'alpha', description: ALPHA_DESCRIPTION },
    resources: [resource(ALPHA_URI, ALPHA_MD), resource(ALPHA_GUIDE_URI, ALPHA_GUIDE)],
  },
  {
    uri: BAD_DIGEST_URI,
    frontmatter: { name: 'bad-digest', description: BAD_DIGEST_DESCRIPTION },
    resources: [{ ...resource(BAD_DIGEST_URI, BAD_DIGEST_MD), digest: `sha256:${'0'.repeat(64)}` }],
  },
  {
    uri: BAD_FRONTMATTER_URI,
    frontmatter: { name: 'bad-frontmatter', description: BAD_FRONTMATTER_ENTRY_DESCRIPTION },
    resources: [resource(BAD_FRONTMATTER_URI, BAD_FRONTMATTER_MD)],
  },
  {
    uri: DUPE_ONE_URI,
    frontmatter: { name: 'dupe', description: DUPE_ONE_DESCRIPTION },
    resources: [resource(DUPE_ONE_URI, DUPE_ONE_MD)],
  },
  {
    uri: DUPE_TWO_URI,
    frontmatter: { name: 'dupe', description: DUPE_TWO_DESCRIPTION },
    resources: [resource(DUPE_TWO_URI, DUPE_TWO_MD)],
  },
  {
    uri: DYNAMIC_URI,
    frontmatter: { name: 'dynamic-skill', description: DYNAMIC_DESCRIPTION },
    resources: 'dynamic',
  },
];

/** Not listed, but served by skills/get. */
export const HIDDEN_SKILL: Skill = {
  uri: HIDDEN_URI,
  frontmatter: { name: 'hidden', description: HIDDEN_DESCRIPTION },
  resources: [resource(HIDDEN_URI, HIDDEN_MD)],
};

// ----------------------------------------------------------------------------
// Board-scoped skills (`--boards` server mode)
// ----------------------------------------------------------------------------

export const BOARD_DESCRIPTION = 'Rank skills a board holds, cheapest first';
export const BOARD_MD = skillMd('retrieval-contract', BOARD_DESCRIPTION, '# Retrieval contract');
export const BOARD_URI = 'skill://board/mcp-cli/retrieval-contract/SKILL.md';

/** Holds the board in an explicit field while keeping a flat-looking URI */
export const SCOPED_FIELD_DESCRIPTION = 'Generated shelf is redrawn on every skill write';
export const SCOPED_FIELD_MD = skillMd(
  'generator-contract',
  SCOPED_FIELD_DESCRIPTION,
  '# Generator contract'
);
export const SCOPED_FIELD_URI = 'skill://generator-contract/SKILL.md';

/** Two boards share one skill name, so only `board/name` disambiguates them */
export const SHARED_DESCRIPTION_A = 'Shelf anatomy, one zoom level per port';
export const SHARED_MD_A = skillMd('shelf-anatomy', SHARED_DESCRIPTION_A, '# Anatomy A');
export const SHARED_URI_A = 'skill://board/mcp-cli/shelf-anatomy/SKILL.md';
export const SHARED_DESCRIPTION_B = 'Shelf anatomy on a second board';
export const SHARED_MD_B = skillMd('shelf-anatomy', SHARED_DESCRIPTION_B, '# Anatomy B');
export const SHARED_URI_B = 'skill://board/other/shelf-anatomy/SKILL.md';

/** Listed skills when the server runs with `--boards`. */
export const BOARD_LISTED_SKILLS: Skill[] = [
  {
    uri: BOARD_URI,
    frontmatter: { name: 'retrieval-contract', description: BOARD_DESCRIPTION },
    resources: [resource(BOARD_URI, BOARD_MD)],
  },
  {
    uri: SCOPED_FIELD_URI,
    frontmatter: { name: 'generator-contract', description: SCOPED_FIELD_DESCRIPTION },
    resources: [resource(SCOPED_FIELD_URI, SCOPED_FIELD_MD)],
    board: 'mcp-cli',
  },
  {
    uri: SHARED_URI_A,
    frontmatter: { name: 'shelf-anatomy', description: SHARED_DESCRIPTION_A },
    resources: [resource(SHARED_URI_A, SHARED_MD_A)],
  },
  {
    uri: SHARED_URI_B,
    frontmatter: { name: 'shelf-anatomy', description: SHARED_DESCRIPTION_B },
    resources: [resource(SHARED_URI_B, SHARED_MD_B)],
  },
];

Object.assign(FILES, {
  [BOARD_URI]: BOARD_MD,
  [SCOPED_FIELD_URI]: SCOPED_FIELD_MD,
  [SHARED_URI_A]: SHARED_MD_A,
  [SHARED_URI_B]: SHARED_MD_B,
});

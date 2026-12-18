/**
 * Skills commands - list and read the skills a server publishes through the
 * MCP Skills extension (SEP-2640), plus unverified raw resource reads
 */

import { writeFile } from 'node:fs/promises';

import {
  type McpConnection,
  debug,
  getConcurrencyLimit,
  getConnection,
  safeClose,
} from '../client.js';
import { processWithConcurrency } from '../concurrency.js';
import {
  type McpServersConfig,
  type ServerConfig,
  getServerConfig,
  getServerSourcePath,
  listServerNames,
  loadConfig,
} from '../config.js';
import {
  type CliError,
  ErrorCode,
  ambiguousSkillError,
  formatCliError,
  resourceReadError,
  serverConnectionError,
  skillNotFoundError,
  skillVerificationError,
  skillsListError,
  skillsNotSupportedError,
} from '../errors.js';
import { formatSkillList, formatRows, oneLine, type Column } from '../output.js';
import {
  type FileContent,
  type Skill,
  type SkillCatalog,
  type SkillLookup,
  isSkillVerificationError,
  matchesSkillRef,
  searchSkills,
  skillBoard,
  skillRef,
} from '../skills.js';

export interface SkillsOptions {
  server?: string;
  configPath?: string;
}

export interface SkillSearchOptions {
  query: string;
  server?: string;
  configPath?: string;
  format?: string;
  quiet: boolean;
  noTrunc: boolean;
}

export interface SkillOptions {
  server: string;
  /** Skill name or SKILL.md URI */
  skill: string;
  /** Path relative to the skill root; defaults to SKILL.md */
  file?: string;
  configPath?: string;
}

export interface ResourceCatOptions {
  server: string;
  uri: string;
  configPath?: string;
  /** Write the decoded contents to this file instead of stdout */
  output?: string;
}

/** JSON-RPC invalid params: what skills/get returns for an unknown URI */
const INVALID_PARAMS = -32602;

/** A CLI-level failure decided while the connection is open */
class CommandError extends Error {
  constructor(readonly cliError: CliError) {
    super(cliError.message);
  }
}

function exitWith(error: CliError): never {
  console.error(formatCliError(error));
  process.exit(error.code);
}

function errorCode(error: unknown): unknown {
  return error instanceof Error && 'code' in error ? error.code : undefined;
}

function isAuthError(error: unknown): boolean {
  return errorCode(error) === ErrorCode.AUTH_ERROR;
}

async function loadConfigOrExit(configPath?: string): Promise<McpServersConfig> {
  try {
    return await loadConfig(configPath);
  } catch (error) {
    console.error((error as Error).message);
    process.exit(ErrorCode.CLIENT_ERROR);
  }
}

/**
 * Run one operation against a server, closing the connection before exiting on failure
 */
async function withServer<T>(
  serverName: string,
  configPath: string | undefined,
  operation: (connection: McpConnection) => Promise<T>,
  onError: (cause: string) => CliError
): Promise<T> {
  const config = await loadConfigOrExit(configPath);

  let serverConfig: ServerConfig;
  try {
    serverConfig = getServerConfig(config, serverName);
  } catch (error) {
    console.error((error as Error).message);
    process.exit(ErrorCode.CLIENT_ERROR);
  }

  let connection: McpConnection;
  try {
    connection = await getConnection(
      serverName,
      serverConfig,
      getServerSourcePath(config, serverName)
    );
  } catch (error) {
    if (isAuthError(error)) {
      console.error((error as Error).message);
      process.exit(ErrorCode.AUTH_ERROR);
    }
    exitWith(serverConnectionError(serverName, (error as Error).message));
  }

  let failure: unknown;
  try {
    return await operation(connection);
  } catch (error) {
    failure = error;
  } finally {
    await safeClose(connection.close);
  }

  if (failure instanceof CommandError) exitWith(failure.cliError);
  if (isSkillVerificationError(failure)) {
    exitWith(skillVerificationError(serverName, failure.message));
  }
  if (isAuthError(failure)) {
    console.error((failure as Error).message);
    process.exit(ErrorCode.AUTH_ERROR);
  }
  exitWith(onError(withRpcCode(failure)));
}

/** The error message, prefixed with its JSON-RPC code when the server sent one */
function withRpcCode(error: unknown): string {
  const message = (error as Error).message;
  const code = errorCode(error);
  return typeof code === 'number' && !message.includes(String(code))
    ? `JSON-RPC error ${code}: ${message}`
    : message;
}

function warnInvalidEntries(serverName: string, catalog: SkillCatalog): void {
  for (const entry of catalog.invalid) {
    console.error(
      `Warning: ${serverName}: skipped invalid skill entry ${entry.uri ?? `#${entry.index}`}: ${entry.reason}`
    );
  }
}

function writeContent(content: FileContent): void {
  if (content.text !== undefined) {
    process.stdout.write(content.text);
  } else if (content.blob !== undefined) {
    process.stdout.write(Buffer.from(content.blob, 'base64'));
  }
}

/**
 * Resolve a skill name (via the listing) or SKILL.md URI (via skills/get, listed or not)
 */
async function resolveSkill(
  connection: McpConnection,
  serverName: string,
  ref: string
): Promise<Skill> {
  if (ref.includes('://')) {
    let lookup: SkillLookup;
    try {
      lookup = await connection.getSkill(ref);
    } catch (error) {
      if (errorCode(error) === INVALID_PARAMS) {
        throw new CommandError(skillNotFoundError(ref, serverName, []));
      }
      throw error;
    }

    if (!lookup.supported) throw new CommandError(skillsNotSupportedError(serverName));
    return lookup.skill;
  }

  const catalog = await connection.listSkills();
  if (!catalog.supported) throw new CommandError(skillsNotSupportedError(serverName));
  warnInvalidEntries(serverName, catalog);

  const matches = catalog.skills.filter((skill) => matchesSkillRef(skill, ref));
  if (matches.length > 1) {
    throw new CommandError(
      ambiguousSkillError(
        ref,
        serverName,
        matches.map((skill) => skill.uri)
      )
    );
  }

  const [skill] = matches;
  if (!skill) {
    const names = catalog.skills.map(skillRef);
    throw new CommandError(skillNotFoundError(ref, serverName, [...new Set(names)]));
  }
  return skill;
}

/** One server's full skill listing */
interface ServerCatalog {
  name: string;
  catalog: SkillCatalog;
}

/**
 * List skills from every server concurrently; servers that fail or don't advertise the
 * extension warn and drop out, so one bad server never hides the rest
 */
async function loadSkillCatalogs(
  config: McpServersConfig,
  serverNames: string[]
): Promise<ServerCatalog[]> {
  const results = await processWithConcurrency(
    serverNames,
    async (name) => {
      let connection: McpConnection | undefined;
      try {
        connection = await getConnection(
          name,
          getServerConfig(config, name),
          getServerSourcePath(config, name)
        );
        return { name, catalog: await connection.listSkills() };
      } catch (error) {
        debug(`${name}: skills listing failed - ${(error as Error).message}`);
        return { name, error: error as Error };
      } finally {
        if (connection) await safeClose(connection.close);
      }
    },
    getConcurrencyLimit()
  );
  results.sort((a, b) => a.name.localeCompare(b.name));

  const catalogs: ServerCatalog[] = [];
  for (const result of results) {
    if (result.error) {
      const hint = isAuthError(result.error)
        ? `run 'mcp auth login ${result.name}'`
        : result.error.message;
      console.error(`Warning: ${result.name}: skills unavailable (${hint})`);
      continue;
    }
    if (!result.catalog?.supported) continue;

    warnInvalidEntries(result.name, result.catalog);
    catalogs.push({ name: result.name, catalog: result.catalog });
  }
  return catalogs;
}

/**
 * `skill ls [server]`: list skills from one server, or from every server that advertises them
 */
export async function skillsCommand(options: SkillsOptions): Promise<void> {
  if (options.server) {
    const serverName = options.server;
    const catalog = await withServer(
      serverName,
      options.configPath,
      (connection) => connection.listSkills(),
      (cause) => skillsListError(serverName, cause)
    );

    if (!catalog.supported) {
      console.log(`Server "${serverName}" does not advertise the skills extension`);
      return;
    }

    warnInvalidEntries(serverName, catalog);
    console.log(formatSkillList([{ name: serverName, skills: catalog.skills }], true));
    return;
  }

  const config = await loadConfigOrExit(options.configPath);
  const catalogs = await loadSkillCatalogs(config, listServerNames(config));

  if (catalogs.length === 0) {
    console.log('No servers advertise the skills extension');
    return;
  }

  console.log(
    formatSkillList(
      catalogs.map(({ name, catalog }) => ({ name, skills: catalog.skills })),
      false
    )
  );
}

// ============================================================================
// skill search
// ============================================================================

export interface SkillSearchRow {
  server: string;
  /** `board/name` when board-scoped, else the name */
  skill: string;
  board?: string;
  name: string;
  description: string;
  uri: string;
  score: number;
  field: 'name' | 'description';
}

const SKILL_SEARCH_COLUMNS: Column<SkillSearchRow>[] = [
  { header: 'SERVER', value: (row) => row.server },
  { header: 'SKILL', value: (row) => row.skill },
  { header: 'MATCH', value: (row) => row.field },
  { header: 'DESCRIPTION', value: (row) => oneLine(row.description), truncate: 70 },
];

function searchRows(serverName: string, catalog: SkillCatalog, query: string): SkillSearchRow[] {
  return searchSkills(catalog.skills, query).map(({ skill, score, field }) => ({
    server: serverName,
    skill: skillRef(skill),
    board: skillBoard(skill),
    name: skill.frontmatter.name,
    description: skill.frontmatter.description,
    uri: skill.uri,
    score,
    field,
  }));
}

/**
 * `skill search <query> [server]`: rank listed skills by name and description. Reads only
 * the listing, so it is cheap; a server without the extension is skipped, not fatal.
 */
export async function skillSearchCommand(options: SkillSearchOptions): Promise<void> {
  const { query, server: serverName } = options;

  let rows: SkillSearchRow[];
  if (serverName) {
    const catalog = await withServer(
      serverName,
      options.configPath,
      (connection) => connection.listSkills(),
      (cause) => skillsListError(serverName, cause)
    );
    if (!catalog.supported) {
      console.log(`Server "${serverName}" does not advertise the skills extension`);
      return;
    }
    warnInvalidEntries(serverName, catalog);
    rows = searchRows(serverName, catalog, query);
  } else {
    const config = await loadConfigOrExit(options.configPath);
    const catalogs = await loadSkillCatalogs(config, listServerNames(config));
    rows = catalogs.flatMap(({ name, catalog }) => searchRows(name, catalog, query));
  }

  if (options.quiet) {
    if (rows.length > 0) console.log(rows.map((row) => `${row.server}/${row.skill}`).join('\n'));
    return;
  }

  if (rows.length === 0 && !options.format) {
    console.log(`No skills found matching "${query}"`);
    console.log('  Tip: matches skill names first, then descriptions');
    console.log("  Tip: Run 'mcp skill ls' to list all skills");
    return;
  }

  console.log(formatRows(rows, SKILL_SEARCH_COLUMNS, options));
}

/**
 * `skill cat <server> <name|uri> [file]`: print one verified skill file
 */
export async function skillCommand(options: SkillOptions): Promise<void> {
  const { server: serverName, skill: ref, file: path } = options;

  const file = await withServer(
    serverName,
    options.configPath,
    async (connection) => {
      const skill = await resolveSkill(connection, serverName, ref);
      return connection.readSkillFile(skill, path);
    },
    (cause) => resourceReadError(serverName, path ? `${ref} ${path}` : ref, cause)
  );

  if (!file.verified) {
    console.error(`Warning: ${file.uri} belongs to a dynamic skill; its content is unverified`);
  }
  writeContent(file);
}

/**
 * `resource cat <server> <uri>`: raw resources/read, unverified
 */
export async function resourceCatCommand(options: ResourceCatOptions): Promise<void> {
  const { server: serverName, uri } = options;

  const contents = await withServer(
    serverName,
    options.configPath,
    (connection) => connection.readResource(uri),
    (cause) => resourceReadError(serverName, uri, cause)
  );

  if (options.output) {
    const bytes = Buffer.concat(contents.map(contentBytes));
    try {
      await writeFile(options.output, bytes);
    } catch (error) {
      exitWith({
        code: ErrorCode.CLIENT_ERROR,
        type: 'OUTPUT_WRITE_FAILED',
        message: `Cannot write ${options.output}`,
        details: (error as Error).message,
      });
    }
    const types = [...new Set(contents.map((c) => c.mimeType ?? 'unknown type'))].join(', ');
    const parts = contents.length === 1 ? '' : `, ${contents.length} contents`;
    console.error(`Wrote ${bytes.length} bytes (${types}${parts}) to ${options.output}`);
    return;
  }

  for (const content of contents) {
    writeContent(content);
  }
}

function contentBytes(content: FileContent): Buffer {
  if (content.text !== undefined) return Buffer.from(content.text);
  if (content.blob !== undefined) return Buffer.from(content.blob, 'base64');
  return Buffer.alloc(0);
}

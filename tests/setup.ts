/**
 * Test preload (bunfig.toml): point Claude Code discovery at an empty config dir,
 * so no test (or CLI it spawns) reads the real ~/.claude.json or ~/.claude settings.
 */

import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.CLAUDE_CONFIG_DIR = mkdtempSync(join(tmpdir(), 'mcp-cli-claude-'));
delete process.env.MCP_CLAUDE_CONFIG;
delete process.env.MCP_NO_CLAUDE;
delete process.env.MCP_CONFIG_PATH;

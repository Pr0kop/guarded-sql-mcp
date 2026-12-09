import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { SERVER_NAME, SERVER_VERSION } from '../../src/server.js';

interface Named {
  name: string;
  version: string;
}

interface Marketplace {
  name: string;
  plugins: Array<Named & { source: string }>;
}

interface McpConfig {
  mcpServers: Record<string, { command: string; args: string[]; env: Record<string, string> }>;
}

function readText(path: string): string {
  return readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
}

function readJson<T>(path: string): T {
  return JSON.parse(readText(path)) as T;
}

it('agrees on name and version across package.json, plugin.json, marketplace.json and the server', () => {
  const pkg = readJson<Named>('package.json');
  const plugin = readJson<Named>('.claude-plugin/plugin.json');
  const marketplace = readJson<Marketplace>('.claude-plugin/marketplace.json');

  expect(SERVER_NAME).toBe('guarded-sql');
  expect([pkg.name, pkg.version]).toEqual([SERVER_NAME, SERVER_VERSION]);
  expect([plugin.name, plugin.version]).toEqual([SERVER_NAME, SERVER_VERSION]);
  expect(marketplace.name).toBe(SERVER_NAME);
  expect(marketplace.plugins).toHaveLength(1);
  expect(marketplace.plugins[0]).toMatchObject({ name: SERVER_NAME, version: SERVER_VERSION, source: './' });
});

it('starts the bundled server with node and env defaults', () => {
  const { mcpServers } = readJson<McpConfig>('.mcp.json');

  expect(Object.keys(mcpServers)).toEqual(['guarded-sql']);
  const server = mcpServers['guarded-sql'];
  expect(server?.command).toBe('node');
  expect(server?.args).toEqual(['${CLAUDE_PLUGIN_ROOT}/dist/server.js']);
  expect(server?.env).toStrictEqual({
    GSQL_DATABASE_URL: '${GSQL_DATABASE_URL:-postgres://agent_7f3a:agent-local-only@localhost:55432/guarded_sql}',
    GSQL_AUDIT_LOG: '${GSQL_AUDIT_LOG:-~/.guarded-sql/audit.jsonl}',
  });
});

it('gives the skill a name and description', () => {
  const text = readText('skills/query-data-safely/SKILL.md');
  const match = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text);
  expect(match).not.toBeNull();
  const [, frontmatter = '', body = ''] = match ?? [];
  const fields = Object.fromEntries(
    frontmatter.split('\n').map((line) => {
      const colon = line.indexOf(': ');
      return [line.slice(0, colon), line.slice(colon + 2)];
    }),
  );

  expect(fields).toEqual({
    name: 'query-data-safely',
    description:
      'Use when answering questions from the organisation database through the guarded-sql tools (list_tables, describe_table, run_query).',
  });
  expect(body.trimEnd().split('\n').length).toBeLessThan(40);
});

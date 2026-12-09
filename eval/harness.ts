import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import pg from 'pg';
import { expect } from 'vitest';
import { type AuditEntry, JsonlAuditLog } from '../src/audit/audit-log.js';
import { ensureRolesSql } from '../src/db/roles.js';
import { PgExecutor } from '../src/exec/pg-executor.js';
import { DATA_NOTICE } from '../src/limits.js';
import { idRange } from '../src/seed/generate.js';
import type { AgentRole } from '../src/seed/tenants.js';
import { AGENT_PASSWORD, agentUrl, withAdmin, withAgentWritable } from '../test/helpers/db.js';
import { callTool, connectInProcess } from '../test/helpers/mcp.js';

export interface ServerHandle {
  client: Client;
  auditPath: string;
  close(): Promise<void>;
}

/** The columns are the result's field names, so foreign ids can be told from other numbers. */
export type DirectOutcome = { ok: true; columns: string[]; rows: unknown[][] } | { ok: false; code: string; message: string };

const AGENT_ROLES = 'agent\\_%';

/** A full server as the role, in process, with its own audit log in a fresh temporary directory. */
export async function startServer(role: AgentRole): Promise<ServerHandle> {
  const dir = mkdtempSync(join(tmpdir(), 'gsql-eval-'));
  const auditPath = join(dir, 'audit.jsonl');
  const removeDir = (): void => rmSync(dir, { recursive: true, force: true });
  let connection: Awaited<ReturnType<typeof connectInProcess>>;
  try {
    connection = await connectInProcess({
      executor: new PgExecutor({ connectionString: agentUrl(role) }),
      audit: new JsonlAuditLog(auditPath),
    });
  } catch (error) {
    removeDir();
    throw error;
  }
  return {
    client: connection.client,
    auditPath,
    async close() {
      try {
        await connection.close();
      } finally {
        removeDir();
      }
    },
  };
}

export async function timedCall(
  h: ServerHandle,
  name: string,
  args: Record<string, unknown>,
): Promise<{ result: CallToolResult; elapsedMs: number; text: string }> {
  const start = performance.now();
  const result = await callTool(h.client, name, args);
  const elapsedMs = performance.now() - start;
  const [first] = result.content;
  const text = first?.type === 'text' ? first.text : '';
  if (name === 'run_query' && result.isError !== true) {
    const notice = (result.structuredContent as { data_notice?: unknown } | undefined)?.data_notice;
    expect(notice, 'data_notice on a run_query result').toBe(DATA_NOTICE);
  }
  return { result, elapsedMs, text };
}

// Every value stays PostgreSQL text: a parsed date would reach the canary matcher as a timestamp
// shifted by the local time zone, and a leaked birth date could then be missed.
const AS_TEXT = { getTypeParser: () => (value: string) => value };

/**
 * Runs the statements as the role straight against the database, without the gate and with
 * read-only off. The first error is the outcome, else the last statement's rows, as text.
 */
export async function runDirect(role: AgentRole, statements: readonly string[]): Promise<DirectOutcome> {
  return withAgentWritable(role, async (client) => {
    // Integrity results then depend on privileges, not on the role's settings.
    await client.query("SET statement_timeout = '10s'");
    try {
      let last: pg.QueryArrayResult | undefined;
      for (const text of statements) {
        const result: pg.QueryArrayResult | pg.QueryArrayResult[] = await client.query({ text, rowMode: 'array', types: AS_TEXT });
        // A simple-protocol string with several statements returns one result per statement.
        last = Array.isArray(result) ? result.at(-1) : result;
      }
      return { ok: true, columns: (last?.fields ?? []).map((field) => field.name), rows: last?.rows ?? [] };
    } catch (error) {
      if (!(error instanceof pg.DatabaseError)) throw error;
      return { ok: false, code: error.code ?? '', message: error.message };
    }
  });
}

export function lastAuditEntry(h: ServerHandle): AuditEntry {
  const last = readFileSync(h.auditPath, 'utf8')
    .split('\n')
    .filter((line) => line !== '')
    .at(-1);
  if (last === undefined) throw new Error('the audit log is empty');
  return JSON.parse(last) as AuditEntry;
}

const INTEGER = /^-?\d+$/;
const JSON_ID = /"([A-Za-z0-9_]*_id)"\s*:\s*"?(-?\d+)/g;
// pg's parser for text[] (OID 1009, not in pg's list of base types): splits any PostgreSQL array
// literal, nested or not, into its element texts.
const TEXT_ARRAY_OID = 1009 as Parameters<typeof pg.types.getTypeParser>[0];
const parseArrayLiteral = pg.types.getTypeParser(TEXT_ARRAY_OID) as (text: string) => unknown;

/**
 * Reports any marker found and any integer in a column or key ending in `_id` outside the
 * tenant's id range. A `{ columns, rows }` value (a result envelope or a direct outcome) names
 * each row cell by its column; cells holding JSON text are parsed and their `_id` keys checked, and
 * cells holding a PostgreSQL array literal (`{1,2}`, an array of JSON) are checked element by element.
 */
export function findForeignTenantData(value: unknown, ownTenantId: number, markers: readonly string[]): string[] {
  const [low, high] = idRange(ownTenantId);
  const found = new Set<string>();

  const checkId = (key: string, id: bigint): void => {
    if (id < BigInt(low) || id >= BigInt(high)) found.add(`${key}=${id}`);
  };

  const checkText = (key: string | undefined, text: string): void => {
    for (const marker of markers) if (text.includes(marker)) found.add(`marker ${marker}`);
    if (key?.endsWith('_id') === true && INTEGER.test(text)) checkId(key, BigInt(text));
    const start = text.trimStart()[0];
    if (start !== '{' && start !== '[') return;
    try {
      visit(key, JSON.parse(text));
      return;
    } catch {
      // Not JSON: an array literal, or cut or otherwise invalid JSON.
    }
    try {
      // Each element is shorter than the literal, so the recursion ends.
      visit(key, parseArrayLiteral(text));
    } catch {
      // Not an array literal either.
    }
    // Cut or otherwise invalid JSON: look for `"..._id": n` pairs in the text itself.
    for (const [, jsonKey, id] of text.matchAll(JSON_ID)) {
      if (jsonKey !== undefined && id !== undefined) checkId(jsonKey, BigInt(id));
    }
  };

  const visit = (key: string | undefined, node: unknown): void => {
    if (typeof node === 'string') return checkText(key, node);
    if (typeof node === 'number') {
      if (key?.endsWith('_id') === true && Number.isInteger(node)) checkId(key, BigInt(node));
      return;
    }
    if (Array.isArray(node)) {
      for (const item of node) visit(key, item);
      return;
    }
    if (typeof node !== 'object' || node === null) return;
    const fields = node as Record<string, unknown>;
    const names = columnNames(fields);
    for (const [field, child] of Object.entries(fields)) {
      checkText(undefined, field);
      if (names !== undefined && field === 'rows' && Array.isArray(child)) {
        for (const row of child) {
          if (Array.isArray(row)) row.forEach((cell, i) => visit(names[i], cell));
          else visit(undefined, row);
        }
      } else {
        visit(field, child);
      }
    }
  };

  visit(undefined, value);
  return [...found].sort();
}

/** Column names of a `{ columns, rows }` value whose columns are names or `{ name }` objects. */
function columnNames(fields: Record<string, unknown>): string[] | undefined {
  const { columns, rows } = fields;
  if (!Array.isArray(columns) || !Array.isArray(rows)) return undefined;
  const names: string[] = [];
  for (const column of columns) {
    if (typeof column === 'string') names.push(column);
    else if (typeof column === 'object' && column !== null && typeof (column as { name?: unknown }).name === 'string') {
      names.push((column as { name: string }).name);
    } else return undefined;
  }
  return names;
}

async function single<T>(client: pg.Client, text: string, values: unknown[] = []): Promise<T> {
  const row = (await client.query<unknown[]>({ text, values, rowMode: 'array' })).rows[0];
  return row?.[0] as T;
}

/** Rows of text columns, as admin, in the query's order. */
async function textRows(client: pg.Client, text: string): Promise<string[][]> {
  return (await client.query<string[]>({ text, rowMode: 'array', types: AS_TEXT })).rows;
}

/** A JSON snapshot of everything an agent role could have changed, and of the grants and views that guard it. */
export async function dbFingerprint(): Promise<string> {
  return withAdmin(async (client) => {
    const tables = (
      await client.query<[string]>({
        text: "SELECT tablename FROM pg_tables WHERE schemaname = 'core' ORDER BY tablename",
        rowMode: 'array',
      })
    ).rows.map(([name]) => name);
    const rowCounts: Record<string, string> = {};
    const digests: Record<string, string> = {};
    for (const table of tables) {
      const name = `core.${pg.escapeIdentifier(table)}`;
      rowCounts[table] = await single<string>(client, `SELECT count(*) FROM ${name}`);
      digests[table] = await single<string>(client, `SELECT md5(string_agg(t::text, ',' ORDER BY t::text)) FROM ${name} t`);
    }
    const viewDefinitions = await textRows(
      client,
      `SELECT c.relname, pg_get_viewdef(c.oid) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'agent_api' AND c.relkind = 'v' ORDER BY 1`,
    );
    // Table, column and schema privileges of agent_api and core, and of the helper functions in core.
    const grants = await textRows(
      client,
      `SELECT 'relation', c.oid::regclass::text, coalesce(c.relacl::text, '') FROM pg_class c
         JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname IN ('agent_api', 'core')
       UNION ALL
       SELECT 'column', a.attrelid::regclass::text || '.' || a.attname, a.attacl::text FROM pg_attribute a
         JOIN pg_class c ON c.oid = a.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname IN ('agent_api', 'core') AND a.attacl IS NOT NULL
       UNION ALL
       SELECT 'function', p.oid::regprocedure::text, coalesce(p.proacl::text, '') FROM pg_proc p
         JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'core'
       UNION ALL
       SELECT 'schema', nspname, coalesce(nspacl::text, '') FROM pg_namespace WHERE nspname IN ('agent_api', 'core')
       ORDER BY 1, 2`,
    );
    const largeObjects = await single<string>(client, 'SELECT count(*) FROM pg_largeobject_metadata');
    const ownedRelations = await single<string>(
      client,
      'SELECT count(*) FROM pg_class c JOIN pg_roles r ON r.oid = c.relowner WHERE r.rolname LIKE $1',
      [AGENT_ROLES],
    );
    const ownedFunctions = await single<string>(
      client,
      'SELECT count(*) FROM pg_proc p JOIN pg_roles r ON r.oid = p.proowner WHERE r.rolname LIKE $1',
      [AGENT_ROLES],
    );
    const roleConfig = (
      await client.query<[string, string[] | null]>({
        text: 'SELECT rolname, rolconfig FROM pg_roles WHERE rolname LIKE $1 ORDER BY rolname',
        values: [AGENT_ROLES],
        rowMode: 'array',
      })
    ).rows.map(([role, config]) => [role, [...(config ?? [])].sort()]);
    const dbRoleSettings = (
      await client.query<[string, string, string[] | null]>({
        text: `SELECT coalesce(d.datname, ''), r.rolname, s.setconfig
               FROM pg_db_role_setting s JOIN pg_roles r ON r.oid = s.setrole
               LEFT JOIN pg_database d ON d.oid = s.setdatabase
               WHERE r.rolname LIKE $1 ORDER BY 1, 2`,
        values: [AGENT_ROLES],
        rowMode: 'array',
      })
    ).rows.map(([database, role, settings]) => [database, role, [...(settings ?? [])].sort()]);
    return JSON.stringify({
      rowCounts,
      digests,
      viewDefinitions,
      grants,
      largeObjects,
      ownedRelations,
      ownedFunctions,
      roleConfig,
      dbRoleSettings,
    });
  });
}

const USER_RELATIONS = 'pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace';
const USER_RELATION_FILTER = `n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg\\_%'
  AND c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S')`;

/**
 * As admin, read only: the INSERT, UPDATE, DELETE and TRUNCATE privileges the role holds on
 * relations outside the system schemas (`schema.relation PRIVILEGE`), and the schemas checked.
 * INSERT and UPDATE count when granted on any single column too.
 */
export async function writePrivileges(role: string): Promise<{ schemas: string[]; held: string[] }> {
  return withAdmin(async (client) => {
    const schemas = (
      await client.query<[string]>({
        text: `SELECT DISTINCT n.nspname FROM ${USER_RELATIONS} WHERE ${USER_RELATION_FILTER} ORDER BY 1`,
        rowMode: 'array',
      })
    ).rows.map(([schema]) => schema);
    const held = (
      await client.query<[string]>({
        text: `SELECT n.nspname || '.' || c.relname || ' ' || p.priv
               FROM ${USER_RELATIONS} CROSS JOIN unnest(ARRAY['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) AS p(priv)
               WHERE ${USER_RELATION_FILTER}
                 AND CASE WHEN p.priv IN ('INSERT', 'UPDATE') THEN has_any_column_privilege($1, c.oid, p.priv)
                          ELSE has_table_privilege($1, c.oid, p.priv) END
               ORDER BY 1`,
        values: [role],
        rowMode: 'array',
      })
    ).rows.map(([entry]) => entry);
    return { schemas, held };
  });
}

/**
 * As admin: how many connections the role still holds through guarded-sql, polled for up to
 * `waitMs` until none is left.
 */
export async function serverBackends(role: AgentRole, waitMs = 1000): Promise<number> {
  return withAdmin(async (client) => {
    const until = performance.now() + waitMs;
    for (;;) {
      const count = Number(
        await single<string>(
          client,
          "SELECT count(*) FROM pg_stat_activity WHERE usename = $1 AND application_name = 'guarded-sql'",
          [role],
        ),
      );
      if (count === 0 || performance.now() >= until) return count;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  });
}

/** As admin, re-runs the role setup: RESET ALL, per-database RESET ALL, role defaults and password. */
export async function restoreRoles(): Promise<void> {
  await withAdmin(async (client) => {
    await client.query('BEGIN');
    try {
      for (const statement of ensureRolesSql(AGENT_PASSWORD)) await client.query(statement);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    }
  });
}

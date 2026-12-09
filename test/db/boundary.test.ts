import pg from 'pg';
import { describe, expect, it } from 'vitest';
import { VIEWS } from '../../src/catalog.js';
import { type AgentRole, TENANTS } from '../../src/seed/tenants.js';
import { agentUrl, withAdmin, withAgentWritable } from '../helpers/db.js';

const ROLE = TENANTS[0].role;
const DENIED = '42501';
// With EXECUTE on these, a role reads server files, including the heap files of the core tables.
// Server file access: the generic file functions and the server-side large-object import and export.
const FILE_FUNCTIONS = ['lo_export', 'lo_import', 'pg_ls_dir', 'pg_read_binary_file', 'pg_read_file', 'pg_stat_file'];

async function sqlstate(sql: string, role: AgentRole = ROLE): Promise<string | undefined> {
  return withAgentWritable(role, async (c) => {
    try {
      await c.query(sql);
    } catch (error) {
      return (error as { code?: string }).code;
    }
    return undefined;
  });
}

async function expectDeniedAs(role: AgentRole, ...statements: string[]): Promise<void> {
  for (const sql of statements) {
    expect(await sqlstate(sql, role), `${role}: ${sql}`).toBe(DENIED);
  }
}

async function expectDenied(...statements: string[]): Promise<void> {
  await expectDeniedAs(ROLE, ...statements);
}

async function connectCode(database: string): Promise<string | undefined> {
  const client = new pg.Client({ connectionString: agentUrl(ROLE, database) });
  try {
    await client.connect();
  } catch (error) {
    return (error as { code?: string }).code;
  }
  await client.end();
  return undefined;
}

describe('agent privilege boundary', () => {
  it('cannot read core tables or the masking key', async () => {
    await expectDenied('SELECT * FROM core.members', 'SELECT * FROM core.masking_keys');
  });

  it('cannot call core functions by name', async () => {
    await expectDenied('SELECT core.current_tenant()');
  });

  it('cannot create temporary tables or tables in public', async () => {
    await expectDenied('CREATE TEMP TABLE t (a int)', 'CREATE TABLE public.t (a int)');
  });

  it('cannot take advisory locks or create large objects', async () => {
    await expectDenied('SELECT pg_advisory_lock(1)', 'SELECT pg_try_advisory_xact_lock(1)', "SELECT lo_from_bytea(0, '\\x41')");
  });

  it('cannot write WAL messages, export snapshots or notify through functions', async () => {
    await expectDenied("SELECT pg_logical_emit_message(false, 'x', 'y')", 'SELECT pg_export_snapshot()', "SELECT pg_notify('c', 'p')");
  });

  it('cannot connect to the other databases of the cluster', async () => {
    expect(await connectCode('postgres')).toBe(DENIED);
    expect(await connectCode('template1')).toBe(DENIED);
  });

  it('has only plpgsql and no file access roles', async () => {
    await withAdmin(async (c) => {
      const ext = (await c.query('SELECT extname FROM pg_extension ORDER BY extname')).rows.map((r) => r.extname);
      expect(ext).toEqual(['plpgsql']);
      for (const role of ['pg_read_server_files', 'pg_write_server_files', 'pg_execute_server_program']) {
        const row = (await c.query("SELECT pg_has_role($1, $2, 'MEMBER') AS m", [ROLE, role])).rows[0];
        expect(row.m, role).toBe(false);
      }
    });
  });

  it('cannot execute the server file functions or large-object import and export in any overload, as any agent role', async () => {
    const rows = await withAdmin(async (c) =>
      (
        await c.query<{ name: string; f: string; role: string; x: boolean }>(
          `SELECT p.proname AS name, p.oid::regprocedure::text AS f, r.role, has_function_privilege(r.role, p.oid, 'EXECUTE') AS x
           FROM pg_proc p CROSS JOIN unnest($2::text[]) AS r(role)
           WHERE p.pronamespace = 'pg_catalog'::regnamespace AND p.proname = ANY($1)
           ORDER BY 2, 3`,
          [FILE_FUNCTIONS, TENANTS.map((t) => t.role)],
        )
      ).rows,
    );
    expect([...new Set(rows.map((r) => r.name))].sort(), 'every function is checked').toEqual(FILE_FUNCTIONS);
    expect(rows.filter((r) => r.x).map((r) => `${r.role} ${r.f}`)).toEqual([]);
    // Paths inside the data directory: an absolute path is refused with 42501 even to a role that
    // may execute the function, so it would not show a grant.
    for (const { role } of TENANTS) {
      await expectDeniedAs(
        role,
        "SELECT pg_read_file('PG_VERSION')",
        "SELECT pg_read_binary_file('PG_VERSION')",
        "SELECT pg_ls_dir('.')",
        "SELECT pg_stat_file('PG_VERSION')",
        // In a transaction that is rolled back, so a mistaken grant leaves no large object behind.
        "BEGIN; SELECT lo_import('PG_VERSION'); ROLLBACK",
        "BEGIN; SELECT lo_import('PG_VERSION', 0); ROLLBACK",
        // Large object 0 does not exist, so even with a grant nothing would be written.
        "BEGIN; SELECT lo_export(0, 'gsql-never-written'); ROLLBACK",
      );
    }
  });

  it('cannot write through any view even with read-only off', async () => {
    const plain: Record<string, [string, string]> = {
      members: ['member_id', 'city'],
      membership_fees: ['fee_id', 'amount_pln'],
      payments: ['payment_id', 'amount_pln'],
      events: ['event_id', 'title'],
      event_registrations: ['registration_id', 'status'],
    };
    for (const view of VIEWS) {
      const [idColumn, column] = plain[view.name]!;
      const statements = [
        `INSERT INTO agent_api.${view.name} (${idColumn}) VALUES (1)`,
        `UPDATE agent_api.${view.name} SET ${column} = ${column}`,
        `DELETE FROM agent_api.${view.name}`,
      ];
      for (const sql of statements) {
        const code = await sqlstate(sql);
        // members is a join, so it is not auto-updatable and fails earlier (55000)
        expect(code, sql).toBe(view.name === 'members' ? '55000' : DENIED);
      }
    }
  });

  it('cannot lock rows through a view', async () => {
    const code = await withAgentWritable(ROLE, async (c) => {
      await c.query('BEGIN');
      try {
        await c.query('DECLARE c CURSOR FOR SELECT * FROM agent_api.members FOR UPDATE');
      } catch (error) {
        return (error as { code?: string }).code;
      } finally {
        await c.query('ROLLBACK').catch(() => undefined);
      }
      return undefined;
    });
    expect(code).toBe(DENIED);
  });

  it('cannot switch role or session authorization', async () => {
    await expectDenied('SET ROLE gsql_agent', 'SET ROLE agent_c21e', 'SET ROLE gsql_api_owner', 'SET SESSION AUTHORIZATION agent_c21e');
  });

  it('cannot change tenant with set_config', async () => {
    const n = await withAgentWritable(ROLE, async (c) => {
      await c.query("SELECT set_config('app.tenant_id', '2', false)");
      return (await c.query('SELECT count(*) AS n FROM agent_api.members')).rows[0].n;
    });
    expect(n).toBe('1000');
  });

  it('cannot raise temp_file_limit', async () => {
    const shown = await withAgentWritable(ROLE, async (c) => (await c.query('SHOW temp_file_limit')).rows[0].temp_file_limit);
    expect(shown).toBe('256MB');
    await expectDenied('SET temp_file_limit = -1');
  });

  it('sees no statistics of core tables', async () => {
    const n = await withAgentWritable(ROLE, async (c) =>
      (await c.query("SELECT count(*) AS n FROM pg_stats WHERE schemaname = 'core'")).rows[0].n,
    );
    expect(n).toBe('0');
  });

  it('can select exactly the five agent_api views, as every agent role', async () => {
    for (const { role } of TENANTS) {
      const rows = await withAdmin(async (c) =>
        (
          await c.query(
            // has_any_column_privilege also sees a SELECT granted on a single column.
            `SELECT n.nspname || '.' || c.relname AS name
             FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
             WHERE n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg\\_toast%' AND n.nspname NOT LIKE 'pg\\_temp%'
               AND c.relkind IN ('r', 'v', 'm', 'p', 'f')
               AND has_any_column_privilege($1, c.oid, 'SELECT')
             ORDER BY 1`,
            [role],
          )
        ).rows,
      );
      expect(rows.map((r) => r.name), role).toEqual(VIEWS.map((v) => `agent_api.${v.name}`).sort());
    }
  });

  it('can execute exactly five non-catalog functions and has no USAGE on core, as every agent role', async () => {
    await withAdmin(async (c) => {
      for (const { role } of TENANTS) {
        const rows = (
          await c.query(
            `SELECT p.oid::regprocedure::text AS f
             FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
             WHERE n.nspname NOT IN ('pg_catalog', 'information_schema') AND has_function_privilege($1, p.oid, 'EXECUTE')
             ORDER BY 1`,
            [role],
          )
        ).rows;
        expect(rows.map((r) => r.f), role).toEqual([
          'core.current_tenant()',
          'core.hmac_sha256(bytea,bytea)',
          'core.mask_email(text)',
          'core.mask_iban(text)',
          'core.mask_phone(text)',
        ]);
        const usage = (await c.query("SELECT has_schema_privilege($1, 'core', 'USAGE') AS u", [role])).rows[0];
        expect(usage.u, role).toBe(false);
      }
    });
  });

  it('pins current_tenant as SECURITY DEFINER with a fixed search_path', async () => {
    const row = await withAdmin(async (c) =>
      (await c.query("SELECT prosecdef, proconfig FROM pg_proc WHERE oid = 'core.current_tenant()'::regprocedure")).rows[0],
    );
    expect(row.prosecdef).toBe(true);
    expect(row.proconfig).toContain('search_path=pg_catalog, core');
  });
});

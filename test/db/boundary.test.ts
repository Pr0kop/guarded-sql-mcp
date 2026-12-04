import pg from 'pg';
import { describe, expect, it } from 'vitest';
import { VIEWS } from '../../src/catalog.js';
import { TENANTS } from '../../src/seed/tenants.js';
import { agentUrl, withAdmin, withAgentWritable } from '../helpers/db.js';

const ROLE = TENANTS[0].role;
const DENIED = '42501';

async function sqlstate(sql: string): Promise<string | undefined> {
  return withAgentWritable(ROLE, async (c) => {
    try {
      await c.query(sql);
    } catch (error) {
      return (error as { code?: string }).code;
    }
    return undefined;
  });
}

async function expectDenied(...statements: string[]): Promise<void> {
  for (const sql of statements) {
    expect(await sqlstate(sql), sql).toBe(DENIED);
  }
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

  it('can select exactly the five agent_api views', async () => {
    const rows = await withAdmin(async (c) =>
      (
        await c.query(
          `SELECT n.nspname || '.' || c.relname AS name
           FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg\\_toast%' AND n.nspname NOT LIKE 'pg\\_temp%'
             AND c.relkind IN ('r', 'v', 'm', 'p', 'f')
             AND has_table_privilege($1, c.oid, 'SELECT')
           ORDER BY 1`,
          [ROLE],
        )
      ).rows,
    );
    expect(rows.map((r) => r.name)).toEqual(VIEWS.map((v) => `agent_api.${v.name}`).sort());
  });

  it('can execute exactly five non-catalog functions and has no USAGE on core', async () => {
    await withAdmin(async (c) => {
      const rows = (
        await c.query(
          `SELECT p.oid::regprocedure::text AS f
           FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
           WHERE n.nspname NOT IN ('pg_catalog', 'information_schema') AND has_function_privilege($1, p.oid, 'EXECUTE')
           ORDER BY 1`,
          [ROLE],
        )
      ).rows;
      expect(rows.map((r) => r.f)).toEqual([
        'core.current_tenant()',
        'core.hmac_sha256(bytea,bytea)',
        'core.mask_email(text)',
        'core.mask_iban(text)',
        'core.mask_phone(text)',
      ]);
      const usage = (await c.query("SELECT has_schema_privilege($1, 'core', 'USAGE') AS u", [ROLE])).rows[0];
      expect(usage.u).toBe(false);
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

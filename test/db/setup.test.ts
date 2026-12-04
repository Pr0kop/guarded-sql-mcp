import { describe, expect, it } from 'vitest';
import { setupDatabase } from '../../src/db/setup.js';
import { TENANTS } from '../../src/seed/tenants.js';
import { ADMIN_URL, AGENT_PASSWORD, DATASET, TEST_MASKING_KEY, withAdmin } from '../helpers/db.js';

const ROLES = TENANTS.map((t) => t.role);

async function count(table: string): Promise<number> {
  return withAdmin(async (c) => Number((await c.query(`SELECT count(*) AS n FROM core.${table}`)).rows[0].n));
}

describe('setup', () => {
  it('loads the generated dataset', async () => {
    expect(await count('tenants')).toBe(DATASET.tenants.length);
    expect(await count('members')).toBe(DATASET.members.length);
    expect(await count('membership_fees')).toBe(DATASET.fees.length);
    expect(await count('payments')).toBe(DATASET.payments.length);
    expect(await count('events')).toBe(DATASET.events.length);
    expect(await count('event_registrations')).toBe(DATASET.registrations.length);
    const perTenant = await withAdmin(async (c) =>
      (await c.query('SELECT tenant_id, count(*)::int AS n FROM core.members GROUP BY tenant_id ORDER BY tenant_id')).rows,
    );
    expect(perTenant.map((r) => r.n)).toEqual([1000, 650, 350]);
  });

  it('maps each agent role to its tenant', async () => {
    const rows = await withAdmin(async (c) =>
      (await c.query('SELECT role_name, tenant_id FROM core.tenant_roles ORDER BY tenant_id')).rows,
    );
    expect(rows).toEqual(TENANTS.map((t) => ({ role_name: t.role, tenant_id: t.id })));
  });

  it('stores the masking key', async () => {
    const rows = await withAdmin(async (c) => (await c.query("SELECT key FROM core.masking_keys WHERE name = 'email'")).rows);
    expect(rows).toHaveLength(1);
    expect(Buffer.compare(rows[0].key, TEST_MASKING_KEY)).toBe(0);
  });

  it('creates agent login roles with fixed attributes and defaults', async () => {
    const rows = await withAdmin(async (c) =>
      (await c.query('SELECT * FROM pg_roles WHERE rolname = ANY($1) ORDER BY rolname', [ROLES])).rows,
    );
    expect(rows).toHaveLength(ROLES.length);
    for (const row of rows) {
      expect(row).toMatchObject({
        rolcanlogin: true, rolsuper: false, rolcreatedb: false, rolcreaterole: false,
        rolreplication: false, rolbypassrls: false, rolinherit: true, rolconnlimit: 10,
      });
      expect([...row.rolconfig].sort()).toEqual([
        'default_transaction_read_only=on',
        'idle_in_transaction_session_timeout=10s',
        'search_path=agent_api',
        'statement_timeout=5s',
        'temp_file_limit=256MB',
      ]);
    }
    const perDatabase = await withAdmin(async (c) =>
      (
        await c.query(
          'SELECT s.setrole FROM pg_db_role_setting s JOIN pg_roles r ON r.oid = s.setrole WHERE s.setdatabase <> 0 AND r.rolname = ANY($1)',
          [ROLES],
        )
      ).rows,
    );
    expect(perDatabase).toHaveLength(0);
  });

  it('grants gsql_agent with inheritance and without SET ROLE', async () => {
    const rows = await withAdmin(async (c) =>
      (
        await c.query(
          `SELECT m.inherit_option, m.set_option FROM pg_auth_members m
           JOIN pg_roles g ON g.oid = m.roleid JOIN pg_roles r ON r.oid = m.member
           WHERE g.rolname = 'gsql_agent' AND r.rolname = ANY($1)`,
          [ROLES],
        )
      ).rows,
    );
    expect(rows).toHaveLength(ROLES.length);
    for (const row of rows) {
      expect(row).toEqual({ inherit_option: true, set_option: false });
    }
  });

  it('creates the owner roles without login', async () => {
    const rows = await withAdmin(async (c) =>
      (
        await c.query(
          "SELECT rolname, rolcanlogin FROM pg_roles WHERE rolname IN ('gsql_core_owner', 'gsql_api_owner', 'gsql_agent') ORDER BY rolname",
        )
      ).rows,
    );
    expect(rows).toEqual([
      { rolname: 'gsql_agent', rolcanlogin: false },
      { rolname: 'gsql_api_owner', rolcanlogin: false },
      { rolname: 'gsql_core_owner', rolcanlogin: false },
    ]);
  });

  it('owns every core table by gsql_core_owner', async () => {
    const rows = await withAdmin(async (c) =>
      (await c.query("SELECT tablename, tableowner FROM pg_tables WHERE schemaname = 'core'")).rows,
    );
    expect(rows.length).toBeGreaterThanOrEqual(8);
    for (const row of rows) {
      expect(row.tableowner).toBe('gsql_core_owner');
    }
  });

  it('resets defaults a role set on itself since the last setup', async () => {
    const role = TENANTS[0].role;
    await withAdmin(async (c) => {
      await c.query(`ALTER ROLE ${role} SET work_mem = '1GB'`);
      await c.query(
        `DO $$ BEGIN EXECUTE format('ALTER ROLE %I IN DATABASE %I SET standard_conforming_strings = off', '${role}', current_database()); END $$`,
      );
    });
    await setupDatabase({ adminUrl: ADMIN_URL, agentPassword: AGENT_PASSWORD, maskingKey: TEST_MASKING_KEY });
    const { config, perDatabase } = await withAdmin(async (c) => ({
      config: (await c.query('SELECT rolconfig FROM pg_roles WHERE rolname = $1', [role])).rows[0].rolconfig as string[],
      perDatabase: (
        await c.query(
          'SELECT s.setrole FROM pg_db_role_setting s JOIN pg_roles r ON r.oid = s.setrole WHERE s.setdatabase <> 0 AND r.rolname = $1',
          [role],
        )
      ).rows,
    }));
    expect([...config].sort()).toEqual([
      'default_transaction_read_only=on',
      'idle_in_transaction_session_timeout=10s',
      'search_path=agent_api',
      'statement_timeout=5s',
      'temp_file_limit=256MB',
    ]);
    expect(perDatabase).toHaveLength(0);
  });

  it('is idempotent', async () => {
    const before = await count('members');
    await expect(
      setupDatabase({ adminUrl: ADMIN_URL, agentPassword: AGENT_PASSWORD, maskingKey: TEST_MASKING_KEY }),
    ).resolves.toMatchObject({ members: DATASET.members.length });
    expect(await count('members')).toBe(before);
  });
});

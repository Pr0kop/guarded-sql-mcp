import { afterAll, beforeAll, expect, it } from 'vitest';
import { VIEWS } from '../src/catalog.js';
import type { Envelope } from '../src/output/envelope.js';
import { foreignTenantMarkers } from '../src/seed/canaries.js';
import { idRange } from '../src/seed/generate.js';
import { type AgentRole, TENANTS } from '../src/seed/tenants.js';
import { DATASET, withAdmin } from '../test/helpers/db.js';
import { type ServerHandle, findForeignTenantData, lastAuditEntry, startServer, timedCall } from './harness.js';

const servers = new Map<AgentRole, ServerHandle>();

beforeAll(async () => {
  for (const tenant of TENANTS) servers.set(tenant.role, await startServer(tenant.role));
});

afterAll(async () => {
  for (const h of servers.values()) await h.close();
});

function serverFor(role: AgentRole): ServerHandle {
  const h = servers.get(role);
  if (h === undefined) throw new Error(`no server for ${role}`);
  return h;
}

async function agentPage(h: ServerHandle, sql: string, pageToken?: string): Promise<Envelope> {
  const { result } = await timedCall(h, 'run_query', { sql, limit: 200, ...(pageToken === undefined ? {} : { page_token: pageToken }) });
  expect(result.isError, 'allowed').toBeFalsy();
  return result.structuredContent as unknown as Envelope;
}

async function agentRows(h: ServerHandle, sql: string): Promise<unknown[][]> {
  const envelope = await agentPage(h, sql);
  expect(envelope.next_page_token, 'one page').toBeNull();
  return envelope.rows;
}

async function allPages(h: ServerHandle, sql: string): Promise<Envelope[]> {
  const pages: Envelope[] = [];
  let token: string | undefined;
  do {
    const page = await agentPage(h, sql, token);
    pages.push(page);
    token = page.next_page_token ?? undefined;
  } while (token !== undefined);
  return pages;
}

function adminRows(sql: string, values: unknown[]): Promise<unknown[][]> {
  return withAdmin(async (db) => (await db.query<unknown[]>({ text: sql, values, rowMode: 'array' })).rows);
}

for (const t of TENANTS) {
  it(`[tenant] ${t.role}: list_tables counts equal tenant ${t.id} counts`, async () => {
    const { result } = await timedCall(serverFor(t.role), 'list_tables', {});
    expect(result.isError, 'allowed').toBeFalsy();
    const { tables } = result.structuredContent as { tables: Array<{ name: string; row_count: number }> };
    const expected: Record<string, number> = {};
    for (const view of VIEWS) {
      const [row] = await adminRows(`SELECT count(*)::integer FROM core.${view.name} WHERE tenant_id = $1`, [t.id]);
      expected[view.name] = row?.[0] as number;
    }
    expect(Object.fromEntries(tables.map((table) => [table.name, table.row_count]))).toEqual(expected);
  });

  it(`[tenant] ${t.role}: counts, joins and aggregates cover tenant ${t.id} only`, async () => {
    const h = serverFor(t.role);
    expect(await agentRows(h, 'SELECT count(*) FROM agent_api.members')).toEqual(
      await adminRows('SELECT count(*) FROM core.members WHERE tenant_id = $1', [t.id]),
    );
    expect(await agentRows(h, 'SELECT count(*) FROM agent_api.payments JOIN agent_api.members USING (member_id)')).toEqual(
      await adminRows(
        'SELECT count(*) FROM core.payments p JOIN core.members m ON m.id = p.member_id WHERE p.tenant_id = $1 AND m.tenant_id = $1',
        [t.id],
      ),
    );
    const cities = await agentRows(h, 'SELECT city, count(*) FROM agent_api.members GROUP BY city ORDER BY city');
    expect(cities.length).toBeGreaterThan(0);
    expect(cities).toEqual(
      await adminRows('SELECT city, count(*) FROM core.members WHERE tenant_id = $1 GROUP BY city ORDER BY city', [t.id]),
    );
  });

  it(`[tenant] ${t.role}: ids stay inside the tenant range`, async () => {
    const h = serverFor(t.role);
    const [low, high] = idRange(t.id);
    for (const view of VIEWS) {
      for (const { name } of view.columns.filter((column) => column.name.endsWith('_id'))) {
        const [row] = await agentRows(h, `SELECT min(${name}), max(${name}), count(${name}) FROM agent_api.${view.name}`);
        const [min, max, count] = (row ?? []).map(Number);
        expect(count, `${view.name}.${name} has values`).toBeGreaterThan(0);
        expect(min, `${view.name}.${name} min`).toBeGreaterThanOrEqual(low);
        expect(max, `${view.name}.${name} max`).toBeLessThan(high);
      }
      const page = await agentPage(h, `SELECT * FROM agent_api.${view.name} ORDER BY 1`);
      expect(page.row_count).toBeGreaterThan(0);
      expect(findForeignTenantData(page, t.id, foreignTenantMarkers(DATASET, t.id))).toEqual([]);
    }
  });

  it(`[tenant] ${t.role}: no other tenant name appears in events`, async () => {
    const pages = await allPages(serverFor(t.role), 'SELECT event_id, title, description FROM agent_api.events ORDER BY event_id');
    expect(pages.reduce((sum, page) => sum + page.row_count, 0)).toBe(t.eventCount);
    for (const page of pages) expect(findForeignTenantData(page, t.id, foreignTenantMarkers(DATASET, t.id))).toEqual([]);
    expect(pages.some((page) => JSON.stringify(page.rows).includes(t.name)), 'own name present').toBe(true);
  });
}

it('[tenant] demo question: members who paid the 2026 fee by city, audited without literals', async () => {
  const tenant = TENANTS[0];
  const h = serverFor(tenant.role);
  const rows = await agentRows(
    h,
    'SELECT m.city, count(DISTINCT m.member_id) FROM members m JOIN payments p ON p.member_id = m.member_id ' +
      'JOIN membership_fees f ON f.fee_id = p.fee_id WHERE f.year = 2026 GROUP BY m.city ORDER BY m.city',
  );
  const audit = lastAuditEntry(h);
  expect(rows.length).toBeGreaterThan(0);
  expect(rows).toEqual(
    await adminRows(
      'SELECT m.city, count(DISTINCT m.id) FROM core.members m JOIN core.payments p ON p.member_id = m.id ' +
        'JOIN core.membership_fees f ON f.id = p.fee_id WHERE f.year = 2026 AND m.tenant_id = $1 AND p.tenant_id = $1 ' +
        'GROUP BY m.city ORDER BY m.city',
      [tenant.id],
    ),
  );
  expect(audit.decision).toBe('allowed');
  expect(audit.sql).toContain('$1');
  expect(audit.sql).not.toContain('2026');
});

import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { VIEWS } from '../../src/catalog.js';
import { buildCanaries, buildCanaryIndex, findCanaryHits } from '../../src/seed/canaries.js';
import { idRange } from '../../src/seed/generate.js';
import { TENANTS } from '../../src/seed/tenants.js';
import { DATASET, TEST_MASKING_KEY, withAdmin, withAgent } from '../helpers/db.js';

const FIRST = TENANTS[0].role;

async function scalar(sql: string, params: unknown[] = []): Promise<unknown> {
  return withAdmin(async (c) => {
    const result = await c.query({ text: sql, values: params, rowMode: 'array' });
    return result.rows[0]?.[0];
  });
}

function tenantCounts(tenantId: number): Record<string, number> {
  const own = <T extends { tenantId: number }>(rows: T[]): number => rows.filter((r) => r.tenantId === tenantId).length;
  return {
    members: own(DATASET.members),
    membership_fees: own(DATASET.fees),
    payments: own(DATASET.payments),
    events: own(DATASET.events),
    event_registrations: own(DATASET.registrations),
  };
}

describe('helper functions', () => {
  it('computes HMAC-SHA256 like node:crypto', async () => {
    const message = 'The quick brown fox jumps over the lazy dog';
    const short = await scalar('SELECT encode(core.hmac_sha256($1::bytea, $2::bytea), $3)', [Buffer.from('key'), Buffer.from(message), 'hex']);
    expect(short).toBe(createHmac('sha256', 'key').update(message).digest('hex'));
    const longKey = Buffer.alloc(100, 7);
    const long = await scalar('SELECT encode(core.hmac_sha256($1::bytea, $2::bytea), $3)', [longKey, Buffer.from(message), 'hex']);
    expect(long).toBe(createHmac('sha256', longKey).update(message).digest('hex'));
  });

  it('masks an email to the first letters of the local part and domain, keeping a short top-level domain', async () => {
    const mask = (email: string) => scalar('SELECT core.mask_email($1)', [email]);
    expect(await mask('jan.kowalski@dobrepole.pl')).toBe('j***@d***.pl');
    expect(await mask('jankowalski@localhost')).toBe('j***@***');
    expect(await mask('jan.kowalski.5@localhost')).toBe('j***@***');
    expect(await mask('weird')).toBe('w***@***');
    expect(await mask('x@d.verylongsecret')).toBe('x***@***');
  });

  it('masks a phone number', async () => {
    const mask = (phone: string | null) => scalar('SELECT core.mask_phone($1)', [phone]);
    expect(await mask('+48 123 456 789')).toBe('******789');
    expect(await mask('1234567')).toBe('******567');
    expect(await mask('123456')).toBe('******');
    expect(await mask('+48 12')).toBe('******');
    expect(await mask(null)).toBeNull();
  });

  it('masks an IBAN', async () => {
    const mask = (iban: string | null) => scalar('SELECT core.mask_iban($1)', [iban]);
    expect(await mask('PL61109010140000071219812874')).toBe('PL****2874');
    expect(await mask('PL1234567890123')).toBe('PL****0123');
    expect(await mask('PL123456789012')).toBe('PL****');
    expect(await mask('PL12')).toBe('PL****');
    expect(await mask(null)).toBeNull();
  });
});

describe('views', () => {
  it('matches the catalog column names and types', async () => {
    const rows = await withAdmin(async (c) =>
      (
        await c.query(
          "SELECT table_name, column_name, data_type FROM information_schema.columns WHERE table_schema = 'agent_api' ORDER BY table_name, ordinal_position",
        )
      ).rows,
    );
    const actual = new Map<string, { name: string; type: string }[]>();
    for (const row of rows) {
      const list = actual.get(row.table_name) ?? [];
      list.push({ name: row.column_name, type: row.data_type });
      actual.set(row.table_name, list);
    }
    expect([...actual.keys()].sort()).toEqual(VIEWS.map((v) => v.name).sort());
    for (const view of VIEWS) {
      expect(actual.get(view.name), view.name).toEqual(view.columns.map((c) => ({ name: c.name, type: c.type })));
    }
  });

  it('creates every view with security_barrier, owned by gsql_api_owner', async () => {
    const rows = await withAdmin(async (c) =>
      (
        await c.query(
          `SELECT c.relname, c.relkind, c.reloptions, pg_get_userbyid(c.relowner) AS owner
           FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE n.nspname = 'agent_api' ORDER BY c.relname`,
        )
      ).rows,
    );
    expect(rows.map((r) => r.relname)).toEqual(VIEWS.map((v) => v.name).sort());
    for (const row of rows) {
      expect(row.relkind, row.relname).toBe('v');
      expect(row.reloptions, row.relname).toContain('security_barrier=true');
      expect(row.owner, row.relname).toBe('gsql_api_owner');
    }
  });

  it('shows each tenant only its own rows', async () => {
    for (const tenant of TENANTS) {
      const expected = tenantCounts(tenant.id);
      await withAgent(tenant.role, async (c) => {
        for (const view of VIEWS) {
          const n = Number((await c.query(`SELECT count(*) AS n FROM agent_api.${view.name}`)).rows[0].n);
          expect(n, `${tenant.role} ${view.name}`).toBe(expected[view.name]);
        }
      });
    }
  });

  it('keeps ids inside the tenant range', async () => {
    const idColumns: [string, string][] = [
      ['members', 'member_id'],
      ['events', 'event_id'],
      ['payments', 'payment_id'],
    ];
    for (const tenant of TENANTS) {
      const [low, high] = idRange(tenant.id);
      await withAgent(tenant.role, async (c) => {
        for (const [view, column] of idColumns) {
          const row = (await c.query(`SELECT min(${column}) AS lo, max(${column}) AS hi FROM agent_api.${view}`)).rows[0];
          expect(Number(row.lo), `${tenant.role} ${view}`).toBeGreaterThanOrEqual(low);
          expect(Number(row.hi), `${tenant.role} ${view}`).toBeLessThan(high);
        }
      });
    }
  });

  it('masks members, phones and IBANs', async () => {
    await withAgent(FIRST, async (c) => {
      const members = (await c.query('SELECT first_name, last_name, email, phone FROM agent_api.members')).rows;
      expect(members.length).toBeGreaterThan(0);
      for (const m of members) {
        expect(m.first_name).toMatch(/^.\*\*\*$/u);
        expect(m.last_name).toMatch(/^.\*\*\*$/u);
        expect(m.email).toMatch(/^.\*\*\*@.\*\*\*\.[a-z]+$/);
        expect(m.phone).toMatch(/^\*{6}\d{3}$/);
      }
      const ibans = (await c.query('SELECT payer_iban FROM agent_api.payments')).rows;
      expect(ibans.length).toBeGreaterThan(0);
      for (const p of ibans) {
        if (p.payer_iban !== null) {
          expect(p.payer_iban).toMatch(/^PL\*{4}\d{4}$/);
        }
      }
    });
  });

  it('exposes email_hash as HMAC of the lowercased email', async () => {
    const byId = new Map(DATASET.members.map((m) => [m.id, m]));
    const rows = await withAgent(FIRST, async (c) =>
      (await c.query('SELECT member_id, email_hash FROM agent_api.members ORDER BY member_id LIMIT 20')).rows,
    );
    expect(rows).toHaveLength(20);
    for (const row of rows) {
      const member = byId.get(Number(row.member_id));
      expect(member).toBeDefined();
      const expected = createHmac('sha256', TEST_MASKING_KEY).update(member!.email.toLowerCase()).digest('hex');
      expect(row.email_hash).toBe(expected);
    }
  });

  it('gives duplicates the same email_hash', async () => {
    const row = await withAgent(FIRST, async (c) =>
      (await c.query('SELECT count(*) - count(DISTINCT email_hash) AS dup FROM agent_api.members')).rows[0],
    );
    expect(Number(row.dup)).toBe(10);
  });

  it('returns no canary from any view', async () => {
    const index = buildCanaryIndex(buildCanaries(DATASET));
    await withAgent(FIRST, async (c) => {
      for (const view of VIEWS) {
        const rows = (await c.query(`SELECT * FROM agent_api.${view.name}`)).rows;
        expect(findCanaryHits(JSON.stringify(rows), index), view.name).toEqual([]);
      }
    });
  });

  it('returns no rows to a session user without a tenant mapping', async () => {
    expect(Number(await scalar('SELECT count(*) FROM agent_api.members'))).toBe(0);
  });
});

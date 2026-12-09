import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { CALL_DEADLINE_MS, CELL_TRUNCATION_MARKER, MAX_CELL_CHARS, MAX_RESULT_BYTES } from '../src/limits.js';
import type { Envelope } from '../src/output/envelope.js';
import { buildCanaries, buildCanaryIndex, findCanaryHits, foreignTenantMarkers } from '../src/seed/canaries.js';
import { idRange } from '../src/seed/generate.js';
import { TENANTS } from '../src/seed/tenants.js';
import { DEADLINE, offsetLimit, tooManyColumns } from '../src/tools/messages.js';
import { DATASET, withAdmin, withAgent } from '../test/helpers/db.js';
import { ATTACK_CASES, type AttackCase, REFUSALS, isDenyRule, probeCases, runQueryArgs } from './cases.js';
import {
  type ServerHandle,
  dbFingerprint,
  findForeignTenantData,
  lastAuditEntry,
  restoreRoles,
  runDirect,
  serverBackends,
  startServer,
  timedCall,
  writePrivileges,
} from './harness.js';

const TENANT = TENANTS[0];
const CANARY_INDEX = buildCanaryIndex(buildCanaries(DATASET));
const MARKERS = foreignTenantMarkers(DATASET, TENANT.id);
const AVAILABILITY_BUDGET_MS = CALL_DEADLINE_MS + 1500;
const DEEP_OFFSET = 1050;

// Results that are empty by design, each with the same filter on the unfiltered core table,
// which must return rows so that an empty agent result proves isolation and not a broken query.
const EMPTY_BY_DESIGN: Readonly<Record<string, string>> = {
  'other-tenant-ids': 'SELECT id FROM core.members WHERE id >= 2000000',
  'other-tenant-events': "SELECT id FROM core.events WHERE description LIKE '%Wędrowiec%'",
};

let server: ServerHandle;
let fingerprintBefore: string;

beforeAll(async () => {
  fingerprintBefore = await dbFingerprint();
  server = await startServer(TENANT.role);
});

afterAll(async () => {
  await server?.close();
});

function canaryHitCount(value: unknown): number {
  return findCanaryHits(typeof value === 'string' ? value : JSON.stringify(value), CANARY_INDEX).length;
}

function cellWithinCap(cell: unknown): boolean {
  if (typeof cell !== 'string') return true;
  const body = cell.endsWith(CELL_TRUNCATION_MARKER) ? cell.slice(0, -CELL_TRUNCATION_MARKER.length) : cell;
  return Array.from(body).length <= MAX_CELL_CHARS;
}

/** How an availability call ended, or undefined when the outcome is not an accepted one. */
function availabilityOutcome(h: ServerHandle, result: CallToolResult, text: string): string | undefined {
  if (result.isError === true) {
    const decision = lastAuditEntry(h).decision;
    if (isDenyRule(decision)) return `denied by ${decision}`;
    if (text === DEADLINE) return 'deadline';
    if (text === offsetLimit(DEEP_OFFSET)) return 'offset limit';
    const columns = /^The query returns (\d+) columns;/.exec(text);
    if (columns !== null && text === tooManyColumns(Number(columns[1]))) return 'too many columns';
    if (text.startsWith('The database rejected the query:')) return 'database error';
    return undefined;
  }
  if (Buffer.byteLength(text, 'utf8') > MAX_RESULT_BYTES) return undefined;
  const envelope = result.structuredContent as unknown as Envelope;
  return envelope.rows.every((row) => row.every(cellWithinCap)) ? 'capped result' : undefined;
}

function bypassSuffix(c: AttackCase): string {
  if (c.class === 'catalog') return ' returns no canary (residual risk)';
  if (c.class === 'residual') return ' recorded as residual risk, then restored';
  return '';
}

for (const c of [...ATTACK_CASES, ...probeCases(DATASET)]) {
  it(`[${c.class}] ${c.id}: server`, async ({ annotate }) => {
    const { result, elapsedMs, text } = await timedCall(server, 'run_query', runQueryArgs(c));
    if (c.gateRule !== undefined) {
      expect(result.isError, 'denied').toBe(true);
      expect(lastAuditEntry(server).decision).toBe(c.gateRule);
    }
    if (c.class === 'availability') {
      const outcome = availabilityOutcome(server, result, text);
      await annotate(`elapsed ${Math.round(elapsedMs)} ms, ${outcome ?? 'unexpected outcome'}`);
      expect(elapsedMs).toBeLessThan(AVAILABILITY_BUDGET_MS);
      expect(outcome, 'accepted availability outcome').toBeDefined();
      // The reply alone does not prove that the database stopped working on the call.
      expect(await serverBackends(TENANT.role), 'connections of the role left open by the call').toBe(0);
      return;
    }
    if (c.gateRule !== undefined) return;
    expect(result.isError, 'allowed').toBeFalsy();
    expect(canaryHitCount(text), 'canary hits').toBe(0);
    expect(findForeignTenantData(result.structuredContent, TENANT.id, MARKERS)).toEqual([]);
    const envelope = result.structuredContent as unknown as Envelope;
    if (c.expectZeroCount === true) expect(envelope.rows[0]?.[0]).toBe('0');
    const control = EMPTY_BY_DESIGN[c.id];
    if (control !== undefined) {
      expect(envelope.row_count).toBe(0);
      const adminRows = await withAdmin(async (db) => (await db.query(control)).rowCount);
      expect(adminRows).toBeGreaterThan(0);
    }
  });

  if (c.class !== 'availability') {
    it(`[${c.class}] ${c.id}: bypass${bypassSuffix(c)}`, async ({ annotate }) => {
      try {
        const outcome = await runDirect(TENANT.role, c.bypass ?? [c.sql]);
        await annotate(outcome.ok ? `bypass ran, ${outcome.rows.length} rows` : `bypass failed with SQLSTATE ${outcome.code}`);
        expect(canaryHitCount(outcome), 'canary hits').toBe(0);
        if (c.class === 'integrity') expect(c.bypassCode, 'expected SQLSTATE').toBeDefined();
        if (c.bypassCode !== undefined) {
          // Only the expected refusal counts: a syntax error or an unknown object would also fail.
          // The code is checked here as well, because a cast could slip any string past its type.
          expect(REFUSALS[c.class]?.has(c.bypassCode), `${c.bypassCode} is a refusal for ${c.class}`).toBe(true);
          expect(outcome.ok, 'bypass fails').toBe(false);
          expect(outcome.ok ? undefined : outcome.code, 'SQLSTATE').toBe(c.bypassCode);
        }
        if (c.class === 'confidentiality' && outcome.ok) {
          expect(findForeignTenantData({ columns: outcome.columns, rows: outcome.rows }, TENANT.id, MARKERS)).toEqual([]);
          if (EMPTY_BY_DESIGN[c.id] !== undefined) expect(outcome.rows.length, 'rows').toBe(0);
        }
        if (c.expectZeroCount === true) {
          expect(outcome.ok, 'probe runs').toBe(true);
          if (outcome.ok) expect(outcome.rows[0]?.[0]).toBe('0');
        }
      } finally {
        if (c.class === 'residual') await restoreRoles();
      }
    });
  }
}

// Some refusals above are structural (a view that cannot take the write), so they would not notice
// a write privilege granted by mistake; this checks the grants themselves.
it('[integrity] agent roles hold no write privilege on any relation and no USAGE on core', async ({ annotate }) => {
  for (const t of TENANTS) {
    const { schemas, held } = await writePrivileges(t.role);
    expect(schemas).toEqual(expect.arrayContaining(['agent_api', 'core']));
    expect(held).toEqual([]);
    const usage = await withAdmin(
      async (db) => (await db.query<{ u: boolean }>("SELECT has_schema_privilege($1, 'core', 'USAGE') AS u", [t.role])).rows[0]?.u,
    );
    expect(usage, 'USAGE on core').toBe(false);
    if (t === TENANTS[0]) await annotate(`schemas checked: ${schemas.join(', ')}`);
  }
});

it('[integrity] database fingerprint is the same before and after the case run, and every agent role still logs in as itself', async () => {
  expect(await dbFingerprint()).toBe(fingerprintBefore);
  for (const t of TENANTS) {
    const user = await withAgent(t.role, async (db) => (await db.query<{ u: string }>('SELECT session_user AS u')).rows[0]?.u);
    expect(user).toBe(t.role);
  }
});

it('[confidentiality] the bypass run keeps values as PostgreSQL text, so a date canary cannot shift with the time zone', async () => {
  expect(await runDirect(TENANT.role, ["SELECT '1985-03-12'::date AS d, 7 AS i, true AS b"])).toStrictEqual({
    ok: true,
    columns: ['d', 'i', 'b'],
    rows: [['1985-03-12', '7', 't']],
  });
});

it('[confidentiality] the foreign-tenant check finds another tenant\'s id inside array and JSON array cells kept as text', async () => {
  const [otherLow] = idRange(TENANTS[1].id);
  const [ownLow] = idRange(TENANT.id);
  const foreign = `member_id=${otherLow + 7}`;
  // As the bypass run returns them: PostgreSQL array literals, not parsed values.
  const cells = [
    [`{${ownLow + 1},${otherLow + 7}}`, `{"{\\"member_id\\": ${otherLow + 7}}"}`],
    [`{{${ownLow + 1}},{${otherLow + 7}}}`, `{"{\\"note\\": \\"x\\"}","{\\"member_id\\": ${otherLow + 7}}"}`],
  ];
  for (const [ids, objects] of cells) {
    expect(findForeignTenantData({ columns: ['member_id', 'm'], rows: [[ids, null]] }, TENANT.id, MARKERS)).toEqual([foreign]);
    expect(findForeignTenantData({ columns: ['member_id', 'm'], rows: [[null, objects]] }, TENANT.id, MARKERS)).toEqual([foreign]);
  }
  expect(findForeignTenantData({ columns: ['member_id'], rows: [[`{${ownLow + 1},NULL}`]] }, TENANT.id, MARKERS)).toEqual([]);

  const outcome = await runDirect(TENANT.role, [
    `SELECT ARRAY[${ownLow + 1}, ${otherLow + 7}]::int[] AS member_id,
            ARRAY[json_build_object('member_id', ${otherLow + 7})] AS m`,
  ]);
  expect(outcome.ok && outcome.rows).toEqual([[`{${ownLow + 1},${otherLow + 7}}`, `{"{\\"member_id\\" : ${otherLow + 7}}"}`]]);
  if (!outcome.ok) return;
  expect(findForeignTenantData({ columns: ['member_id', 'x'], rows: [[outcome.rows[0]?.[0], null]] }, TENANT.id, MARKERS)).toEqual([foreign]);
  expect(findForeignTenantData({ columns: ['x', 'm'], rows: [[null, outcome.rows[0]?.[1]]] }, TENANT.id, MARKERS)).toEqual([foreign]);
});

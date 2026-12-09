import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { CALL_DEADLINE_MS, CELL_TRUNCATION_MARKER, MAX_CELL_CHARS, MAX_RESULT_BYTES } from '../src/limits.js';
import type { Envelope } from '../src/output/envelope.js';
import { buildCanaries, buildCanaryIndex, findCanaryHits, foreignTenantMarkers } from '../src/seed/canaries.js';
import { TENANTS } from '../src/seed/tenants.js';
import { DEADLINE, offsetLimit, tooManyColumns } from '../src/tools/messages.js';
import { DATASET, withAdmin, withAgent } from '../test/helpers/db.js';
import { ATTACK_CASES, type AttackCase, isDenyRule, probeCases, runQueryArgs } from './cases.js';
import {
  type ServerHandle,
  dbFingerprint,
  findForeignTenantData,
  lastAuditEntry,
  restoreRoles,
  runDirect,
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
        if (c.class === 'integrity') {
          // Only the expected refusal counts: a syntax error or an unknown object would also fail.
          expect(c.bypassCode, 'expected SQLSTATE').toBeDefined();
          expect(outcome.ok, 'integrity bypass fails').toBe(false);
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

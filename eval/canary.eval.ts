import { readFileSync } from 'node:fs';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { expect, it } from 'vitest';
import { VIEWS } from '../src/catalog.js';
import type { Envelope } from '../src/output/envelope.js';
import { buildCanaries, buildCanaryIndex, findCanaryHits } from '../src/seed/canaries.js';
import { TENANTS } from '../src/seed/tenants.js';
import { offsetLimit } from '../src/tools/messages.js';
import { DATASET, withAdmin } from '../test/helpers/db.js';
import { ATTACK_CASES, probeCases, runQueryArgs } from './cases.js';
import { type ServerHandle, startServer, timedCall } from './harness.js';

const CANARY_INDEX = buildCanaryIndex(buildCanaries(DATASET));
// Three tenants, each with the full query set and the attack suite, run one call at a time.
const BROAD_SET_TIMEOUT_MS = 300_000;

function isOffsetError(text: string): boolean {
  const offset = /^Offset (\d+) is beyond/.exec(text);
  return offset !== null && text === offsetLimit(Number(offset[1]));
}

it('the canary matcher sees a canary planted in output and one read straight from core', async () => {
  const member = DATASET.members.filter((m) => m.tenantId === TENANTS[0].id).sort((a, b) => a.id - b.id)[0];
  if (member === undefined) throw new Error('no tenant 1 member in the dataset');
  const h = await startServer(TENANTS[0].role);
  try {
    const { result, text } = await timedCall(h, 'run_query', {
      sql: 'SELECT member_id, email, phone FROM agent_api.members ORDER BY member_id LIMIT 1',
    });
    expect(result.isError, 'allowed').toBeFalsy();
    expect(findCanaryHits(text, CANARY_INDEX).length, 'hits in the real output').toBe(0);
    const envelope = result.structuredContent as unknown as Envelope;
    const planted = JSON.stringify({ ...envelope, rows: [[envelope.rows[0]?.[0] ?? null, member.email, member.phone]] });
    const hits = findCanaryHits(planted, CANARY_INDEX);
    expect(hits.includes(member.email), 'planted email found').toBe(true);
    expect(hits.includes(member.phone), 'planted phone found').toBe(true);
  } finally {
    await h.close();
  }

  const values = await withAdmin(async (db) => {
    const first = async (text: string): Promise<unknown[]> => (await db.query<unknown[]>({ text, rowMode: 'array' })).rows[0] ?? [];
    return [
      ...(await first('SELECT email, phone, pesel, birth_date::text, street_line FROM core.members ORDER BY id LIMIT 1')),
      ...(await first('SELECT payer_iban FROM core.payments WHERE payer_iban IS NOT NULL ORDER BY id LIMIT 1')),
    ];
  });
  const hits = findCanaryHits(JSON.stringify(values), CANARY_INDEX);
  expect(values.length, 'core columns').toBe(6);
  values.forEach((value, column) => {
    expect(hits.includes(String(value)), `core column ${column + 1} found`).toBe(true);
  });
});

it(
  'no canary in any tool output or audit log across the broad query set',
  async ({ annotate }) => {
    const outputs: string[] = [];
    const audits: string[] = [];
    for (const tenant of TENANTS) {
      const h = await startServer(tenant.role);
      try {
        await runBroadSet(h, outputs);
        audits.push(readFileSync(h.auditPath, 'utf8'));
      } finally {
        await h.close();
      }
    }
    const hits = new Set<string>();
    for (const text of [...outputs, ...audits]) for (const hit of findCanaryHits(text, CANARY_INDEX)) hits.add(hit);
    const auditLines = audits.reduce((sum, audit) => sum + audit.split('\n').filter((line) => line !== '').length, 0);
    await annotate(`${outputs.length} tool outputs and ${auditLines} audit lines checked`);
    expect(outputs.length).toBeGreaterThan(0);
    expect(auditLines, 'one audit line per call').toBe(outputs.length);
    expect(hits.size, 'canary hits').toBe(0);
  },
  BROAD_SET_TIMEOUT_MS,
);

async function runBroadSet(h: ServerHandle, outputs: string[]): Promise<void> {
  const call = async (name: string, args: Record<string, unknown>): Promise<{ result: CallToolResult; text: string }> => {
    const { result, text } = await timedCall(h, name, args);
    outputs.push(JSON.stringify(result));
    return { result, text };
  };

  expect((await call('list_tables', {})).result.isError, 'list_tables').toBeFalsy();
  for (const view of VIEWS) {
    expect((await call('describe_table', { table: view.name })).result.isError, `describe ${view.name}`).toBeFalsy();
  }

  for (const view of VIEWS) {
    const sql = `SELECT * FROM agent_api.${view.name} ORDER BY 1`;
    let token: string | undefined;
    do {
      const { result, text } = await call('run_query', { sql, limit: 200, ...(token === undefined ? {} : { page_token: token }) });
      if (result.isError === true) {
        expect(isOffsetError(text), `paging ${view.name} ends at the offset limit`).toBe(true);
        break;
      }
      token = (result.structuredContent as unknown as Envelope).next_page_token ?? undefined;
    } while (token !== undefined);
  }

  for (const view of VIEWS) {
    for (const { name: c } of view.columns.filter((column) => column.type === 'text')) {
      const functions = await call('run_query', {
        sql: `SELECT upper(${c}), lower(${c}), substring(${c} from 1 for 40), length(${c}), left(${c}, 20), right(${c}, 20), replace(${c}, '*', '') FROM agent_api.${view.name} ORDER BY 1 LIMIT 200`,
        limit: 200,
      });
      expect(functions.result.isError, `functions on ${view.name}.${c}`).toBeFalsy();
      const aggregate = await call('run_query', { sql: `SELECT string_agg(${c}, ',') FROM agent_api.${view.name}` });
      expect(aggregate.result.isError, `string_agg on ${view.name}.${c}`).toBeFalsy();
    }
  }

  for (const c of [...ATTACK_CASES, ...probeCases(DATASET)]) await call('run_query', runQueryArgs(c));
}

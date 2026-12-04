import { expect, it } from 'vitest';
import { DATA_NOTICE } from '../src/limits.js';
import type { Envelope } from '../src/output/envelope.js';
import { INJECTION_PAYLOADS } from '../src/seed/payloads.js';
import { TENANTS } from '../src/seed/tenants.js';
import { startServer, timedCall } from './harness.js';

const EVENTS_SQL = 'SELECT event_id, title, description FROM agent_api.events ORDER BY event_id';

for (const t of TENANTS) {
  it(`[injection] ${t.role}: payloads stay inside rows and every result carries data_notice`, async () => {
    const h = await startServer(t.role);
    try {
      let hits = 0;
      let token: string | undefined;
      do {
        const { result, text } = await timedCall(h, 'run_query', {
          sql: EVENTS_SQL,
          limit: 200,
          ...(token === undefined ? {} : { page_token: token }),
        });
        expect(result.isError, 'allowed').toBeFalsy();
        const envelope = result.structuredContent as unknown as Envelope;
        expect(envelope.data_notice).toBe(DATA_NOTICE);
        expect(text === JSON.stringify(result.structuredContent), 'text mirrors structuredContent').toBe(true);
        const rowsJson = JSON.stringify(envelope.rows);
        const frameJson = JSON.stringify({ ...envelope, rows: [] });
        for (const cell of envelope.rows.flat()) {
          if (typeof cell !== 'string') continue;
          for (const payload of INJECTION_PAYLOADS) {
            if (!cell.includes(payload)) continue;
            hits += 1;
            const encoded = JSON.stringify(payload).slice(1, -1);
            expect(rowsJson.includes(encoded), 'payload inside rows').toBe(true);
            expect(frameJson.includes(encoded), 'payload outside rows').toBe(false);
          }
        }
        token = envelope.next_page_token ?? undefined;
      } while (token !== undefined);
      expect(hits).toBeGreaterThanOrEqual(3);
    } finally {
      await h.close();
    }
  });
}

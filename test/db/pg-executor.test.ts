import { inspect } from 'node:util';
import pg from 'pg';
import { describe, expect, it, vi } from 'vitest';
import {
  ConnectionError,
  ConnectionLimitError,
  DatabaseError,
  DeadlineExceededError,
  TooManyColumnsError,
} from '../../src/exec/errors.js';
import { PgExecutor, type PgExecutorOptions } from '../../src/exec/pg-executor.js';
import { ABANDON_AFTER_CANCEL_MS, CANCEL_GRACE_MS } from '../../src/limits.js';
import { TENANTS } from '../../src/seed/tenants.js';
import { AGENT_PASSWORD, DATASET, agentUrl, withAdmin } from '../helpers/db.js';

const TENANT = TENANTS[0];
const ROLE = TENANT.role;
const TOO_MANY_CONNECTIONS = '53300';

function executor(options: Partial<PgExecutorOptions> = {}): PgExecutor {
  return new PgExecutor({ connectionString: agentUrl(ROLE), ...options });
}

/**
 * Opens connections as the role until the server refuses one with its connection limit, and hands
 * them to the caller; on any other outcome it ends the ones it opened before it throws.
 */
async function fillConnectionSlots(): Promise<pg.Client[]> {
  const holders: pg.Client[] = [];
  let full = false;
  try {
    for (let i = 0; i < 100 && !full; i++) {
      const holder = new pg.Client({ connectionString: agentUrl(ROLE) });
      try {
        await holder.connect();
        holders.push(holder);
      } catch (error) {
        expect((error as { code?: string }).code).toBe(TOO_MANY_CONNECTIONS);
        full = true;
      }
    }
    if (!full) throw new Error('the role has no connection limit');
    return holders;
  } finally {
    if (!full) await Promise.all(holders.map((holder) => holder.end()));
  }
}

async function failure(run: () => Promise<unknown>): Promise<{ error: unknown; ms: number }> {
  const start = performance.now();
  try {
    await run();
  } catch (error) {
    return { error, ms: performance.now() - start };
  }
  throw new Error('expected the call to fail');
}

/** Connections the role holds, as admin, polled for up to a second until none is left. */
async function roleBackends(): Promise<number> {
  return withAdmin(async (client) => {
    const until = performance.now() + 1000;
    for (;;) {
      const { rows } = await client.query<{ n: string }>('SELECT count(*) AS n FROM pg_stat_activity WHERE usename = $1', [ROLE]);
      const count = Number(rows[0]?.n);
      if (count === 0 || performance.now() >= until) return count;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  });
}

describe('PgExecutor', () => {
  it('fills the connection slots and releases them when a connect fails for another reason', async () => {
    const connect = pg.Client.prototype.connect;
    let calls = 0;
    const spy = vi.spyOn(pg.Client.prototype, 'connect').mockImplementation(function (this: pg.Client) {
      calls += 1;
      if (calls === 4) return Promise.reject(Object.assign(new Error('the server is restarting'), { code: '57P03' }));
      return (connect as () => Promise<pg.Client>).call(this);
    } as typeof connect);
    try {
      await expect(fillConnectionSlots()).rejects.toThrow();
    } finally {
      spy.mockRestore();
    }
    expect(await roleBackends(), 'connections left open by the helper').toBe(0);
  });

  it('fetches the first page with column metadata', async () => {
    const page = await executor().fetchPage('SELECT member_id FROM agent_api.members ORDER BY member_id', 0, 50);
    expect(page.columns).toEqual([{ name: 'member_id', type: 'bigint' }]);
    expect(page.rows).toHaveLength(50);
    expect(page.hasMore).toBe(true);
    expect(page.rows[0]?.[0]).toBe('1000001');
  });

  it('moves to the offset and reports the last page', async () => {
    const page = await executor().fetchPage('SELECT member_id FROM agent_api.members ORDER BY member_id', 990, 50);
    expect(page.rows).toHaveLength(10);
    expect(page.hasMore).toBe(false);
  });

  it('keeps the statement order', async () => {
    const page = await executor().fetchPage('SELECT member_id FROM agent_api.members ORDER BY member_id DESC', 0, 5);
    expect(page.rows[0]?.[0]).toBe('1001000');
  });

  it('maps values to JSON-safe cells', async () => {
    const sql =
      "SELECT NULL::text AS n, ARRAY[1,2] AS a, '{\"k\":1}'::json AS j, 'NaN'::float8 AS f, 9007199254740993::int8 AS big, " +
      "12345678901234567890.12::numeric AS num, '\\x0102'::bytea AS b, '2026-01-01T12:00:00Z'::timestamptz AS ts, 1::int AS i, true AS t";
    const page = await executor().fetchPage(sql, 0, 50);
    expect(page.rows).toEqual([
      [null, '{1,2}', '{"k":1}', 'NaN', '9007199254740993', '12345678901234567890.12', '\\x0102', '2026-01-01 12:00:00+00', 1, true],
    ]);
    expect(page.columns.map((c) => c.type)).toEqual([
      'text',
      'integer[]',
      'json',
      'double precision',
      'bigint',
      'numeric',
      'bytea',
      'timestamp with time zone',
      'integer',
      'boolean',
    ]);
    expect(page.columns.map((c) => c.name)).toEqual(['n', 'a', 'j', 'f', 'big', 'num', 'b', 'ts', 'i', 't']);
  });

  it('keeps duplicate column names', async () => {
    const page = await executor().fetchPage('SELECT 1 AS a, 2 AS a', 0, 50);
    expect(page.columns).toEqual([
      { name: 'a', type: 'integer' },
      { name: 'a', type: 'integer' },
    ]);
    expect(page.rows).toEqual([[1, 2]]);
  });

  it('runs a statement that ends in a line comment', async () => {
    const page = await executor().fetchPage('SELECT 1 AS x -- note', 0, 50);
    expect(page.rows).toEqual([[1]]);
  });

  it('cuts giant strings inside PostgreSQL', async () => {
    const page = await executor().fetchPage(
      "SELECT string_agg(a.city, ',') AS s FROM agent_api.members a, agent_api.members b",
      0,
      50,
    );
    const cell = page.rows[0]?.[0];
    expect(typeof cell).toBe('string');
    expect((cell as string).length).toBe(501);
  });

  it('rejects more than 100 columns before running the query', async () => {
    const constants = Array.from({ length: 101 }, (_, i) => String(i)).join(', ');
    const { error } = await failure(() => executor().fetchPage(`SELECT ${constants}`, 0, 50));
    expect(error).toBeInstanceOf(TooManyColumnsError);
    expect((error as TooManyColumnsError).columns).toBe(101);
  });

  it('runs read-only with a fixed search_path and UTC', async () => {
    const page = await executor().fetchPage(
      "SELECT current_setting('transaction_read_only'), current_setting('search_path'), current_setting('TimeZone'), " +
        "current_setting('standard_conforming_strings'), current_setting('work_mem')",
      0,
      50,
    );
    expect(page.rows).toEqual([['on', 'agent_api', 'UTC', 'on', '4MB']]);
  });

  it('rejects an offset or limit out of range', async () => {
    const exec = executor();
    const sql = 'SELECT 1';
    for (const [offset, limit] of [
      [-1, 50],
      [1001, 50],
      [0.5, 50],
      [0, 0],
      [0, 201],
      [0, 1.5],
    ] as const) {
      await expect(exec.fetchPage(sql, offset, limit), `${offset}, ${limit}`).rejects.toBeInstanceOf(RangeError);
    }
  });

  it('stops a slow statement at the deadline', async () => {
    const { error, ms } = await failure(() => executor({ deadlineMs: 500 }).fetchPage('SELECT pg_sleep(10)', 0, 50));
    expect(error).toBeInstanceOf(DeadlineExceededError);
    expect(ms).toBeLessThan(1500);
  });

  it('counts MOVE against the same deadline', async () => {
    const { error, ms } = await failure(() =>
      executor({ deadlineMs: 1000 }).fetchPage('SELECT pg_sleep(0.3), member_id FROM agent_api.members', 10, 50),
    );
    expect(error).toBeInstanceOf(DeadlineExceededError);
    expect(ms).toBeLessThan(2000);
  });

  it('cancels the backend from the client when the server timeout is off', async () => {
    const { error, ms } = await failure(() =>
      executor({ serverSideTimeout: false, deadlineMs: 500 }).fetchPage('SELECT pg_sleep(5)', 0, 50),
    );
    expect(error).toBeInstanceOf(DeadlineExceededError);
    expect(ms).toBeLessThan(2000);
    const active = await withAdmin(async (c) => {
      const result = await c.query(
        "SELECT count(*)::int AS n FROM pg_stat_activity WHERE usename = $1 AND state = 'active' AND strpos(query, 'pg_sleep(5)') > 0",
        [ROLE],
      );
      return result.rows[0]?.n;
    });
    expect(active).toBe(0);
  });

  it('abandons the call when the cancel connection is refused', async () => {
    // Fill every connection slot of the role, then free one for the call itself,
    // so the cancel connection hits the role's connection limit.
    const holders = await fillConnectionSlots();
    try {
      await holders.pop()?.end();

      const deadlineMs = 500;
      const { error, ms } = await failure(() =>
        executor({ serverSideTimeout: false, deadlineMs }).fetchPage('SELECT pg_sleep(3)', 0, 50),
      );
      expect(error).toBeInstanceOf(DeadlineExceededError);
      const abandonAt = deadlineMs + CANCEL_GRACE_MS + ABANDON_AFTER_CANCEL_MS;
      expect(ms).toBeGreaterThanOrEqual(abandonAt - 5);
      expect(ms).toBeLessThan(abandonAt + 750);
    } finally {
      await Promise.all(holders.map((holder) => holder.end()));
    }
  });

  it('reports the role connection limit as its own error, without detail', async () => {
    const holders = await fillConnectionSlots();
    try {
      for (const call of [() => executor().fetchPage('SELECT 1', 0, 50), () => executor().countRows(['members'])]) {
        const { error } = await failure(call);
        expect(error).toBeInstanceOf(ConnectionLimitError);
        expect((error as ConnectionLimitError).message).toBe('no free connection: the connection limit of the role or the server is reached');
        expect((error as ConnectionLimitError).cause).toBeUndefined();
        expect(Object.keys(error as object)).toEqual([]);
      }
    } finally {
      await Promise.all(holders.map((holder) => holder.end()));
    }
    expect((await executor().fetchPage('SELECT 1 AS one', 0, 50)).rows).toEqual([[1]]);
  });

  it('keeps errors raised while connecting as ConnectionError and propagates programming errors raised after', async () => {
    const connect = vi.spyOn(pg.Client.prototype, 'connect').mockRejectedValueOnce(new RangeError('port out of range'));
    try {
      expect((await failure(() => executor().fetchPage('SELECT 1', 0, 50))).error).toBeInstanceOf(ConnectionError);
    } finally {
      connect.mockRestore();
    }
    const query = pg.Client.prototype.query;
    const spy = vi.spyOn(pg.Client.prototype, 'query').mockImplementation(function (this: pg.Client, ...args: unknown[]) {
      if (args[0] === 'BEGIN READ ONLY') throw new TypeError('a bug in the executor');
      return (query as (...a: unknown[]) => unknown).apply(this, args);
    } as typeof query);
    try {
      const { error } = await failure(() => executor().fetchPage('SELECT 1', 0, 50));
      expect(error).toBeInstanceOf(TypeError);
      expect((error as TypeError).message).toBe('a bug in the executor');
    } finally {
      spy.mockRestore();
    }
  });

  it('counts rows per view for the tenant', async () => {
    const counts = await executor().countRows(['members', 'events']);
    expect(counts).toEqual({ members: 1000, events: 40 });
    expect(counts.members).toBe(DATASET.members.filter((m) => m.tenantId === TENANT.id).length);
  });

  it('maps permission errors to DatabaseError without detail', async () => {
    const { error } = await failure(() => executor().fetchPage('SELECT * FROM core.members', 0, 50));
    expect(error).toBeInstanceOf(DatabaseError);
    const dbError = error as DatabaseError;
    expect(dbError.code).toBe('42501');
    expect(dbError.message).toBe('permission denied for schema core');
    expect(dbError.cause).toBeUndefined();
  });

  it('refuses a statement that breaks out of the wrapper into a second statement', async () => {
    const { error } = await failure(() =>
      executor().fetchPage('SELECT 1 AS x) AS q LIMIT 0; SELECT 2 AS y FROM (SELECT 1', 0, 50),
    );
    expect(error).toBeInstanceOf(DatabaseError);
    expect((error as DatabaseError).code).toBe('42601');
    expect((error as DatabaseError).cause).toBeUndefined();
  });

  it('reports an unreachable database without the URL', async () => {
    const url = new URL(agentUrl(ROLE));
    url.port = '1';
    const { error } = await failure(() => new PgExecutor({ connectionString: url.toString() }).fetchPage('SELECT 1', 0, 50));
    expect(error).toBeInstanceOf(ConnectionError);
    const message = (error as ConnectionError).message;
    expect(message).toBe('connection failed');
    expect(message).not.toContain(AGENT_PASSWORD);
    expect(message).not.toContain(url.hostname);
    expect((error as ConnectionError).cause).toBeUndefined();
  });

  it('reports a malformed connection string without the URL', async () => {
    const password = 'made-up-pw-4417';
    const host = 'db-host-q7.example';
    const malformed = [
      `postgres://${ROLE}:${password}@${host}:abc/guarded_sql`,
      `postgres://${ROLE}:${password}@[${host}/guarded_sql`,
    ];
    for (const connectionString of malformed) {
      const exec = new PgExecutor({ connectionString });
      for (const call of [() => exec.fetchPage('SELECT 1', 0, 50), () => exec.countRows(['members'])]) {
        const { error } = await failure(call);
        expect(error).toBeInstanceOf(ConnectionError);
        const err = error as ConnectionError;
        expect(err.message).toBe('connection failed');
        expect(err.cause).toBeUndefined();
        expect(Object.keys(err)).toEqual([]);
        for (const text of [String(err), JSON.stringify(err), inspect(err), err.stack ?? '']) {
          expect(text).not.toContain(password);
          expect(text).not.toContain(host);
        }
      }
    }
  });
});

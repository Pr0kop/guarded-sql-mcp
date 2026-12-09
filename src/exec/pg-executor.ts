import pg from 'pg';
import {
  ABANDON_AFTER_CANCEL_MS,
  CALL_DEADLINE_MS,
  CANCEL_GRACE_MS,
  MAX_CELL_CHARS,
  MAX_COLUMNS,
  MAX_LIMIT,
  MAX_OFFSET,
} from '../limits.js';
import {
  ConnectionError,
  ConnectionLimitError,
  DatabaseError,
  DeadlineExceededError,
  TooManyColumnsError,
} from './errors.js';
import { BOUNDED_TYPE_OIDS, typeName } from './pg-types.js';
import type { Cell, PageResult, QueryExecutor } from './types.js';

export interface PgExecutorOptions {
  connectionString: string;
  deadlineMs?: number;
  serverSideTimeout?: boolean;
}

type Timed = (query: pg.QueryArrayConfig) => Promise<pg.QueryArrayResult>;

/** The extended protocol accepts one statement only, so text wrapping the agent's SQL cannot carry a second. */
interface SingleStatementQuery extends pg.QueryArrayConfig {
  queryMode: 'extended';
}

const APPLICATION_NAME = 'guarded-sql';
const MAX_CONNECT_MS = 2000;
const QUERY_CANCELED = '57014';
const TOO_MANY_CONNECTIONS = '53300';
// One extra character shows the caller that a value was cut.
const FETCHED_CELL_CHARS = MAX_CELL_CHARS + 1;

const SESSION_SETTINGS = [
  'SET LOCAL search_path = agent_api',
  "SET LOCAL TimeZone = 'UTC'",
  'SET LOCAL standard_conforming_strings = on',
  "SET LOCAL work_mem = '4MB'",
];

const asText = (value: string): string => value;
const asBoolean = (value: string): boolean => value === 't';
const asNumber = (value: string): number => Number(value);

// Only bool, int2 and int4 are parsed; everything else stays text, so int8 and numeric keep full precision.
const CELL_TYPES = {
  getTypeParser: (oid: number) => {
    if (oid === 16) return asBoolean;
    if (oid === 21 || oid === 23) return asNumber;
    return asText;
  },
};

function ignore(): void {}

function arrayQuery(text: string): pg.QueryArrayConfig {
  return { text, rowMode: 'array' };
}

function singleStatement(text: string): SingleStatementQuery {
  return { text, rowMode: 'array', queryMode: 'extended' };
}

function connectTimeout(remainingMs: number): number {
  // 0 disables pg's connect timeout.
  return Math.max(1, Math.floor(Math.min(remainingMs, MAX_CONNECT_MS)));
}

function cursorQuery(statement: string, fields: readonly pg.FieldDef[]): string {
  if (fields.length === 0) {
    return `SELECT FROM (\n${statement}\n) AS q`;
  }
  const aliases = fields.map((_, i) => `c${i + 1}`);
  const projection = fields.map((field, i) => {
    const column = `q.c${i + 1}`;
    return BOUNDED_TYPE_OIDS.has(field.dataTypeID) ? column : `left(${column}::text, ${FETCHED_CELL_CHARS})`;
  });
  return `SELECT ${projection.join(', ')} FROM (\n${statement}\n) AS q(${aliases.join(', ')})`;
}

function isProgrammingError(error: unknown): error is Error {
  return error instanceof TypeError || error instanceof RangeError || error instanceof ReferenceError;
}

/**
 * Keeps only fixed text or the server's primary message and SQLSTATE. While connecting, anything but 53300 is a
 * connection failure, even a RangeError (a bad port); once connected, a programming error passes through and is
 * reported as internal.
 */
function toExecutorError(error: unknown, connected: boolean): Error {
  if (error instanceof DeadlineExceededError || error instanceof TooManyColumnsError) {
    return error;
  }
  if (error instanceof pg.DatabaseError) {
    // Sent during start-up, before connect() resolves.
    if (error.code === TOO_MANY_CONNECTIONS) {
      return new ConnectionLimitError();
    }
    if (connected) {
      return error.code === QUERY_CANCELED ? new DeadlineExceededError() : new DatabaseError(error.message, error.code ?? 'XX000');
    }
  }
  if (connected && isProgrammingError(error)) {
    return error;
  }
  return new ConnectionError();
}

function newClient(config: pg.ClientConfig): pg.Client {
  let client: pg.Client;
  try {
    client = new pg.Client(config);
  } catch {
    // A malformed connection string throws here, and the driver's error can echo the URL.
    throw new ConnectionError();
  }
  // An abandoned or dropped connection must not raise an unhandled 'error' event.
  client.on('error', ignore);
  return client;
}

export class PgExecutor implements QueryExecutor {
  readonly #connectionString: string;
  readonly #deadlineMs: number;
  readonly #serverSideTimeout: boolean;

  constructor(options: PgExecutorOptions) {
    this.#connectionString = options.connectionString;
    this.#deadlineMs = options.deadlineMs ?? CALL_DEADLINE_MS;
    this.#serverSideTimeout = options.serverSideTimeout ?? true;
  }

  async fetchPage(statement: string, offset: number, limit: number): Promise<PageResult> {
    if (!Number.isInteger(offset) || offset < 0 || offset > MAX_OFFSET) {
      throw new RangeError(`offset must be an integer from 0 to ${MAX_OFFSET}`);
    }
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
      throw new RangeError(`limit must be an integer from 1 to ${MAX_LIMIT}`);
    }
    return this.#runWithDeadline(async (timed) => {
      const probe = await timed(singleStatement(`SELECT * FROM (\n${statement}\n) AS q LIMIT 0`));
      if (probe.fields.length > MAX_COLUMNS) {
        throw new TooManyColumnsError(probe.fields.length);
      }
      const columns = probe.fields.map((field) => ({ name: field.name, type: typeName(field.dataTypeID) }));
      await timed(singleStatement(`DECLARE c NO SCROLL CURSOR FOR ${cursorQuery(statement, probe.fields)}`));
      if (offset > 0) {
        await timed(arrayQuery(`MOVE FORWARD ${offset} IN c`));
      }
      const fetched = (await timed(arrayQuery(`FETCH FORWARD ${limit + 1} FROM c`))).rows as Cell[][];
      return { columns, rows: fetched.slice(0, limit), hasMore: fetched.length > limit };
    });
  }

  async countRows(views: readonly string[]): Promise<Record<string, number>> {
    return this.#runWithDeadline(async (timed) => {
      const counts: [string, number][] = [];
      for (const view of views) {
        const result = await timed(arrayQuery(`SELECT count(*) FROM agent_api.${pg.escapeIdentifier(view)}`));
        counts.push([view, Number(result.rows[0]?.[0])]);
      }
      return Object.fromEntries(counts);
    });
  }

  /** statement_timeout is the primary limit; the cancel from a second connection and the abandon are fallbacks. */
  async #runWithDeadline<T>(work: (timed: Timed) => Promise<T>): Promise<T> {
    const deadline = performance.now() + this.#deadlineMs;
    const remaining = (): number => deadline - performance.now();
    const client = newClient({
      connectionString: this.#connectionString,
      application_name: APPLICATION_NAME,
      connectionTimeoutMillis: connectTimeout(remaining()),
      types: CELL_TYPES,
    });

    let pid: number | undefined;
    let settled = false;
    let abandon: (error: Error) => void = ignore;
    const abandoned = new Promise<never>((_resolve, reject) => {
      abandon = reject;
    });
    let abandonTimer: NodeJS.Timeout | undefined;
    const cancelTimer = setTimeout(() => {
      if (pid !== undefined) {
        this.#cancelBackend(pid, () => settled).catch(ignore);
      }
      abandonTimer = setTimeout(() => {
        abandon(new DeadlineExceededError());
        client.end().catch(ignore);
      }, ABANDON_AFTER_CANCEL_MS);
    }, this.#deadlineMs + CANCEL_GRACE_MS);

    const timed: Timed = async (query) => {
      const left = remaining();
      if (left <= 0) {
        throw new DeadlineExceededError();
      }
      if (this.#serverSideTimeout) {
        // 0 disables statement_timeout.
        await client.query(`SET LOCAL statement_timeout = ${Math.max(1, Math.floor(left))}`);
      }
      return client.query(query);
    };

    const run = async (): Promise<T> => {
      let connected = false;
      try {
        await client.connect();
        connected = true;
        const backend = await client.query<[number]>({ text: 'SELECT pg_backend_pid()', rowMode: 'array' });
        pid = backend.rows[0]?.[0];
        await client.query('BEGIN READ ONLY');
        for (const setting of SESSION_SETTINGS) {
          await client.query(setting);
        }
        const result = await work(timed);
        await client.query('ROLLBACK');
        return result;
      } catch (error) {
        throw toExecutorError(error, connected);
      } finally {
        await client.end().catch(ignore);
      }
    };

    try {
      // Once abandoned, the race still observes run(), so its late rejection is handled.
      return await Promise.race([run(), abandoned]);
    } finally {
      settled = true;
      clearTimeout(cancelTimer);
      clearTimeout(abandonTimer);
    }
  }

  async #cancelBackend(pid: number, isSettled: () => boolean): Promise<void> {
    const canceller = newClient({
      connectionString: this.#connectionString,
      application_name: APPLICATION_NAME,
      connectionTimeoutMillis: ABANDON_AFTER_CANCEL_MS,
    });
    try {
      await canceller.connect();
      // The call may have finished while this connection was opening.
      if (!isSettled()) {
        await canceller.query('SELECT pg_cancel_backend($1)', [pid]);
      }
    } finally {
      await canceller.end();
    }
  }
}

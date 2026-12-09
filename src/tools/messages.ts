import type { AuditErrorCode } from '../audit/audit-log.js';
import {
  ConnectionError,
  ConnectionLimitError,
  DatabaseError,
  DeadlineExceededError,
  TooManyColumnsError,
} from '../exec/errors.js';
import { CALL_DEADLINE_MS, MAX_COLUMNS, MAX_LIMIT, MAX_OFFSET, MAX_RESULT_BYTES, MAX_SQL_CHARS } from '../limits.js';
import { ColumnsTooLargeError, ResultTooLargeError, cutCell } from '../output/envelope.js';
import { PageTokenError } from '../output/page-token.js';

export const unknownTable = (name: string): string =>
  `Unknown table \`${name}\`. Call list_tables to see available tables.`;

export const DEADLINE = `The query did not finish within the ${CALL_DEADLINE_MS / 1000} s limit. Add filters, aggregate, or reduce joins, then try again.`;

/**
 * PostgreSQL can quote a value from a row in its message (for example a failed cast), so the
 * message is cut like a cell to keep it from becoming an unbounded channel for row data.
 */
export const databaseError = (msg: string): string => `The database rejected the query: ${String(cutCell(msg).value)}.`;

export const CONNECTION =
  'Could not connect to the database. Check GSQL_DATABASE_URL and that PostgreSQL is running (docker compose up -d).';

// SQLSTATE 53300 comes from the role's connection limit and from the server's (max_connections).
export const BUSY =
  'The database has no free connection for this call: too many calls of this tenant are running at once, ' +
  'or the database server is at its own connection limit. Wait for running calls to finish and try again.';

export const tooManyColumns = (n: number): string =>
  `The query returns ${n} columns; the limit is ${MAX_COLUMNS}. Select fewer columns.`;

export const RESULT_TOO_LARGE = `A single row is larger than the ${MAX_RESULT_BYTES / 1024} KB result limit. Select fewer or shorter columns.`;

export const COLUMNS_TOO_LARGE = `The column names alone exceed the ${MAX_RESULT_BYTES / 1024} KB page limit; use shorter column aliases.`;

export const offsetLimit = (n: number): string =>
  `Offset ${n} is beyond the ${MAX_OFFSET}-row paging limit. Aggregate or filter the query instead of paging through raw rows.`;

export const TOKEN_MALFORMED = 'Invalid page_token. Run the query again without page_token to start from the first page.';

export const TOKEN_OTHER_QUERY =
  'This page_token belongs to a different query. Send the same sql with this token, or omit page_token to start over.';

export const AUDIT_FAILED = 'The audit log could not be written, so the result was withheld. Check GSQL_AUDIT_LOG.';

export const INTERNAL = 'Internal error in guarded-sql. No result is available.';

export const sqlLength = (n: number): string =>
  `The SQL is ${n} characters long; send at most ${MAX_SQL_CHARS} characters.`;

export const LIMIT_RANGE = `limit must be an integer from 1 to ${MAX_LIMIT}.`;

/** The message and audit code for an expected failure; any other error is rethrown. */
export function expectedFailure(error: unknown): { message: string; code: AuditErrorCode } {
  if (error instanceof DeadlineExceededError) return { message: DEADLINE, code: 'timeout' };
  if (error instanceof ConnectionError) return { message: CONNECTION, code: 'connection_error' };
  if (error instanceof ConnectionLimitError) return { message: BUSY, code: 'busy' };
  if (error instanceof DatabaseError) return { message: databaseError(error.message), code: 'database_error' };
  if (error instanceof TooManyColumnsError) return { message: tooManyColumns(error.columns), code: 'too_many_columns' };
  if (error instanceof ColumnsTooLargeError) return { message: COLUMNS_TOO_LARGE, code: 'result_too_large' };
  if (error instanceof ResultTooLargeError) return { message: RESULT_TOO_LARGE, code: 'result_too_large' };
  if (error instanceof PageTokenError) {
    return { message: error.kind === 'malformed' ? TOKEN_MALFORMED : TOKEN_OTHER_QUERY, code: 'page_token' };
  }
  throw error;
}

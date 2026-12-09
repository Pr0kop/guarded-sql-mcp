import { createHmac } from 'node:crypto';
import { appendFileSync, closeSync, fstatSync, mkdirSync, openSync, readSync, statSync } from 'node:fs';
import { dirname } from 'node:path';
import type { DenyRule } from '../sql/gate.js';
import { SqlParseError } from '../sql/parser.js';
import { redactSql } from '../sql/redact.js';

export type ToolName = 'list_tables' | 'describe_table' | 'run_query';
export type AuditDecision = 'allowed' | 'unknown_table' | 'invalid_input' | DenyRule;
export type AuditErrorCode =
  | 'timeout'
  | 'database_error'
  | 'connection_error'
  | 'busy'
  | 'too_many_columns'
  | 'result_too_large'
  | 'offset_limit'
  | 'page_token'
  | 'internal';

export interface AuditEntry {
  ts: string;
  tool: ToolName;
  decision: AuditDecision;
  sql?: string;
  sql_fingerprint?: string;
  sql_length?: number;
  table?: string;
  row_count: number | null;
  duration_ms: number;
  error?: AuditErrorCode;
}

export interface AuditSink {
  /** Throws when the entry cannot be stored. */
  write(entry: AuditEntry): void;
}

export class JsonlAuditLog implements AuditSink {
  // A failed append can leave a torn line. It is looked for only on the first write and after a failed append:
  // before every append, another server's append in progress would look torn and get an empty line.
  #checkForTornLine = true;

  constructor(private readonly path: string) {}

  write(entry: AuditEntry): void {
    mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 });
    const prefix = this.#checkForTornLine && endsInsideLine(this.path) ? '\n' : '';
    try {
      appendFileSync(this.path, `${prefix}${JSON.stringify(entry)}\n`, { mode: 0o600 });
    } catch (error) {
      this.#checkForTornLine = true;
      throw error;
    }
    this.#checkForTornLine = false;
  }
}

/** Reads only a regular file (a pipe or device could block); anything unreadable counts as false. */
function endsInsideLine(path: string): boolean {
  let fd: number;
  try {
    if (statSync(path, { throwIfNoEntry: false })?.isFile() !== true) return false;
    fd = openSync(path, 'r');
  } catch {
    return false;
  }
  try {
    // fstat, not the stat above: another server may have appended in between.
    const { size } = fstatSync(fd);
    if (size === 0) return false;
    const last = Buffer.alloc(1);
    // Nothing read: the file was cut after fstat (log rotation).
    return readSync(fd, last, 0, 1, size - 1) === 1 && last[0] !== 0x0a;
  } finally {
    closeSync(fd);
  }
}

export function fingerprintSql(sql: string, key: Buffer): string {
  return createHmac('sha256', key).update(sql, 'utf8').digest('hex').slice(0, 32);
}

export function sqlAuditFields(
  sql: string,
  key: Buffer,
): { sql: string } | { sql_fingerprint: string; sql_length: number } {
  try {
    return { sql: redactSql(sql) };
  } catch (error) {
    if (!(error instanceof SqlParseError)) throw error;
    return { sql_fingerprint: fingerprintSql(sql, key), sql_length: sql.length };
  }
}

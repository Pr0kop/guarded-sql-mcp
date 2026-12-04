import { createHmac } from 'node:crypto';
import { appendFileSync, mkdirSync } from 'node:fs';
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
  constructor(private readonly path: string) {}

  write(entry: AuditEntry): void {
    mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 });
    appendFileSync(this.path, `${JSON.stringify(entry)}\n`, { mode: 0o600 });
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

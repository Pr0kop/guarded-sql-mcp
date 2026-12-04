import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { type AuditEntry, JsonlAuditLog, fingerprintSql, sqlAuditFields } from '../../src/audit/audit-log.js';

const key = Buffer.from('k'.repeat(32));
const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'gsql-audit-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const entry: AuditEntry = {
  ts: '2026-12-03T10:00:00.000Z',
  tool: 'run_query',
  decision: 'allowed',
  sql: 'SELECT $1',
  row_count: 1,
  duration_ms: 3,
};

describe('sqlAuditFields', () => {
  it('logs redacted SQL for parseable input', () => {
    expect(sqlAuditFields("SELECT 'Jan Kowalski'", key)).toEqual({ sql: 'SELECT $1' });
  });

  it('logs only a fingerprint and length for unparseable input', () => {
    const fields = sqlAuditFields('SELEC 85031412345', key);
    expect(fields).not.toHaveProperty('sql');
    expect(fields).toMatchObject({ sql_length: 17 });
    expect((fields as { sql_fingerprint: string }).sql_fingerprint).toMatch(/^[0-9a-f]{32}$/);
    expect(JSON.stringify(fields)).not.toContain('85031412345');
  });

  it('keeps fingerprints stable per key', () => {
    const other = Buffer.from('z'.repeat(32));
    expect(fingerprintSql('SELEC 1', key)).toBe(fingerprintSql('SELEC 1', key));
    expect(fingerprintSql('SELEC 1', key)).not.toBe(fingerprintSql('SELEC 1', other));
  });
});

describe('JsonlAuditLog', () => {
  it('appends one JSON line per entry with private permissions', () => {
    const dir = join(tempDir(), 'logs');
    const path = join(dir, 'audit.jsonl');
    const log = new JsonlAuditLog(path);
    log.write(entry);
    log.write({ ...entry, row_count: null });
    const lines = readFileSync(path, 'utf8').trimEnd().split('\n');
    expect(lines).toHaveLength(2);
    expect(lines.map((line) => JSON.parse(line))).toEqual([entry, { ...entry, row_count: null }]);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(statSync(dir).mode & 0o777).toBe(0o700);
  });

  it('throws when the log cannot be written', () => {
    const log = new JsonlAuditLog(tempDir());
    expect(() => log.write(entry)).toThrow();
  });
});

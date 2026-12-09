import { appendFileSync, chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AuditEntry } from '../../src/audit/audit-log.js';

// A real file; only the next append can be made to fail, after writing part of its line (a full
// disk) or nothing (a file that is briefly not writable).
const failure = vi.hoisted(() => ({ next: undefined as 'part' | 'nothing' | undefined }));
// What a read of the file's last byte sees: another server's append still in progress, or a file
// truncated (log rotation) between the size check and the read.
const reads = vi.hoisted(() => ({ seeWriteInProgress: false, truncateBeforeRead: undefined as string | undefined }));
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return {
    ...actual,
    readSync: (fd: number, buffer: Buffer, offset: number, length: number, position: number) => {
      if (reads.truncateBeforeRead !== undefined) {
        actual.truncateSync(reads.truncateBeforeRead, 0);
        reads.truncateBeforeRead = undefined;
      }
      const read = actual.readSync(fd, buffer, offset, length, position);
      if (reads.seeWriteInProgress) buffer[offset] = '}'.charCodeAt(0);
      return read;
    },
    appendFileSync: (path: string, data: string, options?: { mode?: number }) => {
      const kind = failure.next;
      failure.next = undefined;
      if (kind === 'part') {
        actual.appendFileSync(path, data.slice(0, 10), options);
        throw Object.assign(new Error('no space left on device'), { code: 'ENOSPC' });
      }
      if (kind === 'nothing') throw Object.assign(new Error('permission denied'), { code: 'EACCES' });
      actual.appendFileSync(path, data, options);
    },
  };
});

const { JsonlAuditLog } = await import('../../src/audit/audit-log.js');

function entry(n: number): AuditEntry {
  return { ts: '2026-12-03T10:00:00.000Z', tool: 'list_tables', decision: 'allowed', row_count: n, duration_ms: 1 };
}
const line = (n: number): string => JSON.stringify(entry(n));

const dirs: string[] = [];
function auditPath(): string {
  const dir = mkdtempSync(join(tmpdir(), 'gsql-torn-'));
  dirs.push(dir);
  return join(dir, 'audit.jsonl');
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('JsonlAuditLog', () => {
  it('writes one line per entry and no empty line, into a new or an existing empty file', () => {
    for (const existing of [false, true]) {
      const path = auditPath();
      if (existing) writeFileSync(path, '');
      const log = new JsonlAuditLog(path);
      for (const n of [1, 2, 3]) log.write(entry(n));
      expect(readFileSync(path, 'utf8')).toBe(`${line(1)}\n${line(2)}\n${line(3)}\n`);
    }
  });

  it('starts the next entry on a new line after an append that failed part way', () => {
    const path = auditPath();
    const log = new JsonlAuditLog(path);
    log.write(entry(1));
    failure.next = 'part';
    expect(() => log.write(entry(2))).toThrow('no space left on device');
    log.write(entry(3));
    log.write(entry(4));
    expect(readFileSync(path, 'utf8').split('\n')).toEqual([line(1), line(2).slice(0, 10), line(3), line(4), '']);
  });

  it('leaves no empty line after an append that failed without writing anything', () => {
    const path = auditPath();
    const log = new JsonlAuditLog(path);
    log.write(entry(1));
    failure.next = 'nothing';
    expect(() => log.write(entry(2))).toThrow('permission denied');
    log.write(entry(3));
    expect(readFileSync(path, 'utf8')).toBe(`${line(1)}\n${line(3)}\n`);
  });

  it('starts on a new line after a torn line that an earlier process or another server left', () => {
    const path = auditPath();
    appendFileSync(path, `${line(1)}\n${line(2).slice(0, 10)}`);
    new JsonlAuditLog(path).write(entry(3));
    new JsonlAuditLog(path).write(entry(4));
    expect(readFileSync(path, 'utf8').split('\n')).toEqual([line(1), line(2).slice(0, 10), line(3), line(4), '']);
  });

  it('leaves no empty line when two servers append to the same file in turn', () => {
    const path = auditPath();
    const first = new JsonlAuditLog(path);
    const second = new JsonlAuditLog(path);
    first.write(entry(1));
    second.write(entry(2));
    // From now on any read of the last byte would see the other server's line half written.
    reads.seeWriteInProgress = true;
    try {
      for (let n = 3; n <= 12; n++) (n % 2 === 1 ? first : second).write(entry(n));
    } finally {
      reads.seeWriteInProgress = false;
    }
    const lines = readFileSync(path, 'utf8').split('\n');
    expect(lines.at(-1)).toBe('');
    expect(lines.slice(0, -1)).toEqual(Array.from({ length: 12 }, (_, i) => line(i + 1)));
  });

  it('adds no leading empty line when the file is emptied between its size check and the read', () => {
    const path = auditPath();
    appendFileSync(path, `${line(1)}\n`);
    reads.truncateBeforeRead = path;
    new JsonlAuditLog(path).write(entry(2));
    expect(reads.truncateBeforeRead, 'the read happened').toBeUndefined();
    expect(readFileSync(path, 'utf8')).toBe(`${line(2)}\n`);
  });

  it.skipIf(process.getuid?.() === 0)('still appends to a file it may write but not read', () => {
    const path = auditPath();
    appendFileSync(path, `${line(1)}\n`);
    chmodSync(path, 0o200);
    new JsonlAuditLog(path).write(entry(2));
    chmodSync(path, 0o600);
    expect(readFileSync(path, 'utf8')).toBe(`${line(1)}\n${line(2)}\n`);
  });
});

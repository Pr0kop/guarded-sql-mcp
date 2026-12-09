import { describe, expect, it } from 'vitest';
import type { Cell, PageResult } from '../../src/exec/types.js';
import { CELL_TRUNCATION_MARKER, DATA_NOTICE, MAX_CELL_CHARS, MAX_RESULT_BYTES } from '../../src/limits.js';
import { ColumnsTooLargeError, ResultTooLargeError, buildEnvelope, cutCell } from '../../src/output/envelope.js';
import { decodePageToken } from '../../src/output/page-token.js';

const SQL = 'SELECT 1';
const ctx = { offset: 0, sql: SQL };
const textCol = [{ name: 'c', type: 'text' }];
const bytes = (value: unknown): number => Buffer.byteLength(JSON.stringify(value));

function page(rows: Cell[][], hasMore = false, columns = textCol): PageResult {
  return { columns, rows, hasMore };
}

describe('cutCell', () => {
  it('leaves exactly 500 code points unchanged and cuts 501', () => {
    const at = 'a'.repeat(MAX_CELL_CHARS);
    expect(cutCell(at)).toEqual({ value: at, cut: false });
    const over = cutCell('a'.repeat(MAX_CELL_CHARS + 1));
    expect(over).toEqual({ value: 'a'.repeat(MAX_CELL_CHARS) + CELL_TRUNCATION_MARKER, cut: true });
  });

  it('counts code points, with a multi-unit character at the boundary', () => {
    const emoji = '\u{1F600}';
    const at = 'a'.repeat(MAX_CELL_CHARS - 1) + emoji;
    expect(at.length).toBe(MAX_CELL_CHARS + 1);
    expect(cutCell(at)).toEqual({ value: at, cut: false });
    const over = 'a'.repeat(MAX_CELL_CHARS - 1) + emoji + 'b';
    expect(cutCell(over)).toEqual({ value: 'a'.repeat(MAX_CELL_CHARS - 1) + emoji + CELL_TRUNCATION_MARKER, cut: true });
  });

  it('cuts 501 emoji to 500 emoji plus the marker', () => {
    const result = cutCell('\u{1F600}'.repeat(MAX_CELL_CHARS + 1));
    expect(result.value).toBe('\u{1F600}'.repeat(MAX_CELL_CHARS) + CELL_TRUNCATION_MARKER);
    expect(result.cut).toBe(true);
  });

  it('passes non-string cells through', () => {
    for (const cell of [null, 12345678901, 1.5, true, false, ''] as Cell[]) {
      expect(cutCell(cell)).toEqual({ value: cell, cut: false });
    }
  });
});

describe('buildEnvelope', () => {
  it('wraps a page with the data notice', () => {
    const envelope = buildEnvelope(page([['x'], ['y']]), ctx);
    expect(envelope.columns).toEqual(textCol);
    expect(envelope.rows).toEqual([['x'], ['y']]);
    expect(envelope.row_count).toBe(2);
    expect(envelope.data_notice).toBe(DATA_NOTICE);
    expect(envelope.truncated).toBe(false);
    expect(envelope.next_page_token).toBeNull();
  });

  it('builds a valid envelope for an empty page', () => {
    const envelope = buildEnvelope(page([]), { offset: 10, sql: SQL });
    expect(envelope).toEqual({ columns: textCol, rows: [], row_count: 0, truncated: false, next_page_token: null, data_notice: DATA_NOTICE });
  });

  it('issues a token when more rows exist', () => {
    const more = buildEnvelope(page([['x'], ['y']], true), { offset: 30, sql: SQL });
    expect(more.next_page_token).not.toBeNull();
    expect(decodePageToken(more.next_page_token as string, SQL)).toBe(32);
    expect(more.truncated).toBe(false);
    expect(buildEnvelope(page([['x']], false), ctx).next_page_token).toBeNull();
  });

  it('cuts long cells and marks the result truncated', () => {
    const envelope = buildEnvelope(page([['a'.repeat(501), 'b'.repeat(500), 42, null]], false, [
      { name: 'a', type: 'text' }, { name: 'b', type: 'text' }, { name: 'n', type: 'int4' }, { name: 'z', type: 'text' },
    ]), ctx);
    expect(envelope.rows[0]).toEqual(['a'.repeat(500) + CELL_TRUNCATION_MARKER, 'b'.repeat(500), 42, null]);
    expect(envelope.truncated).toBe(true);
    expect(envelope.next_page_token).toBeNull();
  });

  it('does not mark truncated when only exactly 500 character cells exist', () => {
    expect(buildEnvelope(page([['b'.repeat(500)]]), ctx).truncated).toBe(false);
  });

  it('caps the serialized envelope at 16 KB and continues with a token', () => {
    const rows = Array.from({ length: 200 }, () => ['x'.repeat(400)]);
    const envelope = buildEnvelope(page(rows, true), { offset: 100, sql: SQL });
    expect(bytes(envelope)).toBeLessThanOrEqual(MAX_RESULT_BYTES);
    expect(envelope.row_count).toBeLessThan(200);
    expect(envelope.row_count).toBe(envelope.rows.length);
    expect(envelope.row_count).toBeGreaterThan(0);
    expect(envelope.truncated).toBe(true);
    expect(decodePageToken(envelope.next_page_token as string, SQL)).toBe(100 + envelope.row_count);
    // keeps the maximum number of rows: one more would not fit
    const more = buildEnvelope(page(rows.slice(0, envelope.row_count + 1), true), { offset: 100, sql: SQL });
    expect(more.row_count).toBe(envelope.row_count);
  });

  it('drops rows without hasMore and still issues a token', () => {
    const rows = Array.from({ length: 100 }, () => ['x'.repeat(400)]);
    const envelope = buildEnvelope(page(rows, false), ctx);
    expect(envelope.row_count).toBeLessThan(100);
    expect(decodePageToken(envelope.next_page_token as string, SQL)).toBe(envelope.row_count);
  });

  it('accepts an envelope exactly at the byte cap and drops a row when one byte over', () => {
    // two rows of k columns; the last cell of row two is sized so the whole envelope is exactly the cap
    const manual = (columns: { name: string; type: string }[], rows: Cell[][]): number =>
      bytes({ columns, rows, row_count: rows.length, truncated: false, next_page_token: null, data_notice: DATA_NOTICE });
    for (let k = 10; k < 80; k += 1) {
      const columns = Array.from({ length: k }, (_, i) => ({ name: `c${i}`, type: 'text' }));
      const fill = (last: number): Cell[][] => [
        columns.map(() => 'a'.repeat(250)),
        columns.map((_, i) => (i === k - 1 ? 'b'.repeat(last) : 'a'.repeat(250))),
      ];
      const pad = MAX_RESULT_BYTES - manual(columns, fill(0));
      if (pad < 1 || pad > 499) continue;
      const exact = buildEnvelope(page(fill(pad), false, columns), ctx);
      expect(bytes(exact)).toBe(MAX_RESULT_BYTES);
      expect(exact.row_count).toBe(2);
      expect(exact.truncated).toBe(false);
      expect(exact.next_page_token).toBeNull();
      const over = buildEnvelope(page(fill(pad + 1), false, columns), ctx);
      expect(over.row_count).toBe(1);
      expect(over.truncated).toBe(true);
      expect(bytes(over)).toBeLessThanOrEqual(MAX_RESULT_BYTES);
      expect(decodePageToken(over.next_page_token as string, SQL)).toBe(1);
      return;
    }
    throw new Error('no column count produced an exact fit');
  });

  it('measures the cap in UTF-8 bytes', () => {
    const rows = Array.from({ length: 30 }, () => ['ł'.repeat(300)]);
    const envelope = buildEnvelope(page(rows), ctx);
    expect(bytes(envelope)).toBeLessThanOrEqual(MAX_RESULT_BYTES);
    expect(envelope.row_count).toBeLessThan(30);
    expect(envelope.row_count).toBeGreaterThan(0);
    expect(JSON.stringify(envelope).length).toBeLessThan(MAX_RESULT_BYTES);
    // ASCII of the same character count would fit more rows
    const ascii = buildEnvelope(page(rows.map(() => ['l'.repeat(300)])), ctx);
    expect(ascii.row_count).toBeGreaterThan(envelope.row_count);
  });

  it('throws when a single row is larger than the cap, with a fixed message', () => {
    const columns = Array.from({ length: 40 }, (_, i) => ({ name: `c${i}`, type: 'text' }));
    const row = columns.map(() => 'secret_cell_value'.padEnd(500, 'z'));
    let caught: unknown;
    try {
      buildEnvelope(page([row], true, columns), ctx);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ResultTooLargeError);
    expect((caught as Error).name).toBe('ResultTooLargeError');
    expect((caught as Error).message).not.toContain('secret_cell_value');
    expect(Object.keys(caught as object)).toEqual([]);
  });

  it('throws its own error when the column names alone exceed the cap, with or without rows', () => {
    // Control characters are escaped six-fold in JSON, so 100 short aliases are enough.
    const columns = Array.from({ length: 100 }, () => ({ name: '\u0001'.repeat(60), type: 'integer' }));
    for (const rows of [[], [columns.map(() => 1)]]) {
      let caught: unknown;
      try {
        buildEnvelope(page(rows, false, columns), ctx);
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(ColumnsTooLargeError);
      expect((caught as Error).name).toBe('ColumnsTooLargeError');
      expect(Object.keys(caught as object)).toEqual([]);
    }
  });

  it('blames the column names only when a result without rows would not fit either, at the byte boundary', () => {
    const named = (length: number) => [{ name: 'n'.repeat(length), type: 'text' }];
    // What a query that matches nothing returns: no rows, no token, not truncated.
    const emptySize = (length: number): number =>
      bytes({ columns: named(length), rows: [], row_count: 0, truncated: false, next_page_token: null, data_notice: DATA_NOTICE });
    const fit = MAX_RESULT_BYTES - emptySize(0);
    expect(emptySize(fit)).toBe(MAX_RESULT_BYTES);

    const empty = buildEnvelope(page([], false, named(fit)), ctx);
    expect(bytes(empty)).toBe(MAX_RESULT_BYTES);
    expect(empty.row_count).toBe(0);
    for (const rows of [[], [['x']]]) {
      expect(() => buildEnvelope(page(rows, rows.length > 0, named(fit + 1)), ctx)).toThrow(ColumnsTooLargeError);
    }

    // The empty result fits, but no row can join it once the page token is added: the row message.
    for (const length of [fit - 5, fit]) {
      let caught: unknown;
      try {
        buildEnvelope(page([['x']], true, named(length)), ctx);
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(ResultTooLargeError);
      expect(caught).not.toBeInstanceOf(ColumnsTooLargeError);
    }
  });

  it('keeps every row of an exact fit when a cell was cut', () => {
    // With a cut cell, no token and at most nine rows, the envelope is exactly the size estimate.
    const full = 'b'.repeat(MAX_CELL_CHARS);
    for (let width = 1; width <= 10; width++) {
      const columns = Array.from({ length: width }, (_, i) => ({ name: `c${i}`, type: 'text' }));
      for (let n = 2; n <= 9; n++) {
        const rows = (pad: number): Cell[][] =>
          Array.from({ length: n }, (_, r) =>
            columns.map((_, c) => (r === 0 && c === 0 ? full + 'x' : r === n - 1 && c === width - 1 ? 'a'.repeat(pad) : full)),
          );
        const sizeOf = (pad: number): number =>
          bytes({
            columns,
            rows: rows(pad).map((row) => row.map((cell) => cutCell(cell).value)),
            row_count: n,
            truncated: true,
            next_page_token: null,
            data_notice: DATA_NOTICE,
          });
        const pad = MAX_RESULT_BYTES - sizeOf(0);
        if (pad < 0 || pad > MAX_CELL_CHARS) continue;
        const envelope = buildEnvelope(page(rows(pad), false, columns), ctx);
        expect(bytes(envelope)).toBe(MAX_RESULT_BYTES);
        expect(envelope.truncated).toBe(true);
        expect(envelope.row_count).toBe(n);
        expect(envelope.next_page_token).toBeNull();
        return;
      }
    }
    throw new Error('no row count produced an exact fit');
  });

  it('keeps the first rows in order, never the last', () => {
    const rows = Array.from({ length: 200 }, (_, i) => [`${String(i).padStart(3, '0')}${'x'.repeat(397)}`]);
    const envelope = buildEnvelope(page(rows, true), ctx);
    expect(envelope.row_count).toBeGreaterThan(0);
    expect(envelope.row_count).toBeLessThan(200);
    expect(envelope.rows).toEqual(rows.slice(0, envelope.row_count));
  });

  it('counts the token in the size', () => {
    // Pages that fit exactly without a token must drop a row once hasMore adds one.
    const columns = [{ name: 'c', type: 'text' }];
    const manual = (rows: Cell[][]): number =>
      bytes({ columns, rows, row_count: rows.length, truncated: false, next_page_token: null, data_notice: DATA_NOTICE });
    for (let n = 2; n < 100; n += 1) {
      const rows = (last: number): Cell[][] =>
        Array.from({ length: n }, (_, i) => [i === n - 1 ? 'a'.repeat(last) : String(i).padStart(3, '0').padEnd(250, 'a')]);
      const pad = MAX_RESULT_BYTES - manual(rows(0));
      if (pad < 1 || pad > 499) continue;
      const without = buildEnvelope(page(rows(pad), false, columns), ctx);
      expect(without.row_count).toBe(n);
      expect(bytes(without)).toBe(MAX_RESULT_BYTES);
      const withMore = buildEnvelope(page(rows(pad), true, columns), ctx);
      expect(withMore.row_count).toBeLessThan(n);
      expect(withMore.rows).toEqual(rows(pad).slice(0, withMore.row_count));
      expect(withMore.next_page_token).not.toBeNull();
      expect(bytes(withMore)).toBeLessThanOrEqual(MAX_RESULT_BYTES);
      expect(decodePageToken(withMore.next_page_token as string, SQL)).toBe(withMore.row_count);
      return;
    }
    throw new Error('no row count produced an exact fit');
  });

  it.each([
    ['501 emoji', '\u{1F600}'.repeat(501)],
    ['500 quotes', '"'.repeat(500)],
  ])('rejects a very wide 200 row page quickly: %s', (_label, value) => {
    const columns = Array.from({ length: 100 }, (_, i) => ({ name: `c${i}`, type: 'text' }));
    const rows = Array.from({ length: 200 }, () => columns.map(() => value));
    const started = performance.now();
    expect(() => buildEnvelope(page(rows, true, columns), ctx)).toThrow(ResultTooLargeError);
    // A guard against quadratic work, not a speed test: generous enough for a slow shared runner.
    expect(performance.now() - started).toBeLessThan(2000);
  });
});

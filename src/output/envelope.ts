import type { Cell, ColumnInfo, PageResult } from '../exec/types.js';
import { CELL_TRUNCATION_MARKER, DATA_NOTICE, MAX_CELL_CHARS, MAX_RESULT_BYTES } from '../limits.js';
import { encodePageToken } from './page-token.js';

export interface Envelope {
  columns: ColumnInfo[];
  rows: Cell[][];
  row_count: number;
  truncated: boolean;
  next_page_token: string | null;
  data_notice: string;
}

export class ResultTooLargeError extends Error {
  static {
    this.prototype.name = 'ResultTooLargeError';
  }

  constructor(message = 'a single row is larger than the result size limit; select fewer or shorter columns') {
    super(message);
  }
}

/** Even a page without rows is over the cap: the column names alone are too long. */
export class ColumnsTooLargeError extends ResultTooLargeError {
  static {
    this.prototype.name = 'ColumnsTooLargeError';
  }

  constructor() {
    super('the column names alone exceed the result size limit; use shorter column aliases');
  }
}

/** Cuts strings longer than MAX_CELL_CHARS code points; other cells pass unchanged. */
export function cutCell(cell: Cell): { value: Cell; cut: boolean } {
  // UTF-16 length is an upper bound of the code point count, so short strings skip the split.
  if (typeof cell !== 'string' || cell.length <= MAX_CELL_CHARS) return { value: cell, cut: false };
  const points = Array.from(cell);
  if (points.length <= MAX_CELL_CHARS) return { value: cell, cut: false };
  return { value: points.slice(0, MAX_CELL_CHARS).join('') + CELL_TRUNCATION_MARKER, cut: true };
}

export function buildEnvelope(page: PageResult, ctx: { offset: number; sql: string }): Envelope {
  // Rows are cut lazily, one at a time, and each is serialized once, so the work stays linear
  // and rows past the point where the cap is exceeded are never touched.
  const cutRows: Cell[][] = [];
  const rowCut: boolean[] = [];

  const assemble = (count: number): Envelope => {
    const dropped = count < page.rows.length;
    return {
      columns: page.columns,
      rows: cutRows.slice(0, count),
      row_count: count,
      truncated: rowCut.slice(0, count).some(Boolean) || dropped,
      next_page_token: dropped || page.hasMore ? encodePageToken(ctx.offset + count, ctx.sql) : null,
      data_notice: DATA_NOTICE,
    };
  };
  const size = (envelope: Envelope): number => Buffer.byteLength(JSON.stringify(envelope), 'utf8');

  // Lower bound of the envelope size: no rows, no token, and truncated true (the shorter word).
  // The real envelope only adds the token, longer counters and the rows, so the walk below finds
  // an upper bound of the row count that the final check then confirms.
  const base = size({
    columns: page.columns,
    rows: [],
    row_count: 0,
    truncated: true,
    next_page_token: null,
    data_notice: DATA_NOTICE,
  });

  let total = base;
  for (const row of page.rows) {
    let cut = false;
    const cells = row.map((cell) => {
      const result = cutCell(cell);
      if (result.cut) cut = true;
      return result.value;
    });
    total += Buffer.byteLength(JSON.stringify(cells), 'utf8') + (cutRows.length > 0 ? 1 : 0);
    if (total > MAX_RESULT_BYTES) break;
    cutRows.push(cells);
    rowCut.push(cut);
  }

  for (let count = cutRows.length; count >= 0; count -= 1) {
    const envelope = assemble(count);
    if (size(envelope) <= MAX_RESULT_BYTES) {
      if (count === 0 && page.rows.length > 0) throw new ResultTooLargeError();
      return envelope;
    }
  }
  // Not even an empty page fits. The column names alone are to blame when the result of a query
  // that matches nothing (no rows, no token, not truncated) is over the cap too; otherwise no row
  // fits next to the columns and the page token.
  const empty = size({
    columns: page.columns,
    rows: [],
    row_count: 0,
    truncated: false,
    next_page_token: null,
    data_notice: DATA_NOTICE,
  });
  throw empty > MAX_RESULT_BYTES ? new ColumnsTooLargeError() : new ResultTooLargeError();
}

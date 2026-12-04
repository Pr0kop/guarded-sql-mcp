// Engine-neutral contract: another database adapter would implement QueryExecutor.

export interface ColumnInfo {
  name: string;
  type: string;
}

export type Cell = string | number | boolean | null;

export interface PageResult {
  columns: ColumnInfo[];
  rows: Cell[][];
  hasMore: boolean;
}

export interface QueryExecutor {
  /** Returns at most `limit` rows starting at `offset`. */
  fetchPage(statement: string, offset: number, limit: number): Promise<PageResult>;
  /** Counts the rows of each view under one deadline for all counts. */
  countRows(views: readonly string[]): Promise<Record<string, number>>;
}

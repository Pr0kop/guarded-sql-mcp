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
  fetchPage(statement: string, offset: number, limit: number): Promise<PageResult>;
  /** One deadline covers all the counts. */
  countRows(views: readonly string[]): Promise<Record<string, number>>;
}

import { VIEWS } from '../catalog.js';
import type { QueryExecutor } from '../exec/types.js';
import { expectedFailure } from './messages.js';
import type { AuditDraft, ListTablesOutput, ToolReply } from './schemas.js';

export const LIST_TABLES_DESCRIPTION =
  'List the tables (views) you can query, with a one-line description and the exact number of rows visible to your organisation. Start here.';

export async function listTables(executor: QueryExecutor, draft: AuditDraft): Promise<ToolReply<ListTablesOutput>> {
  let counts: Record<string, number>;
  try {
    counts = await executor.countRows(VIEWS.map((view) => view.name));
  } catch (error) {
    const failure = expectedFailure(error);
    draft.error = failure.code;
    return { message: failure.message };
  }
  const tables = VIEWS.map((view) => {
    const rowCount = counts[view.name];
    if (rowCount === undefined) throw new TypeError('the executor returned no row count for a view');
    return { name: view.name, description: view.description, row_count: rowCount };
  });
  draft.row_count = tables.length;
  return { structured: { tables } };
}

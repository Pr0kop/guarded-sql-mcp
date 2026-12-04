import { findView } from '../catalog.js';
import { unknownTable } from './messages.js';
import type { AuditDraft, DescribeTableOutput, ToolReply } from './schemas.js';

export const DESCRIBE_TABLE_DESCRIPTION =
  'Show the columns of one table: name, type, description and how personal data in it is masked, plus query hints. Call it before writing SQL against a table.';

export function describeTable(table: string, draft: AuditDraft): ToolReply<DescribeTableOutput> {
  const view = findView(table);
  if (view === undefined) {
    // The reply may echo the name the agent sent; the audit log never stores it.
    draft.decision = 'unknown_table';
    return { message: unknownTable(table) };
  }
  draft.decision = 'allowed';
  draft.table = view.name;
  draft.row_count = view.columns.length;
  return {
    structured: {
      table: view.name,
      description: view.description,
      columns: view.columns.map((column) => ({ ...column })),
      hints: [...view.hints],
    },
  };
}

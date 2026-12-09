import { MAX_TREE_DEPTH } from '../limits.js';
import { cutCell } from '../output/envelope.js';
import {
  ALLOWED_CAST_TYPES,
  ALLOWED_FUNCTIONS,
  ALLOWED_NODE_TYPES,
  ALLOWED_SQL_VALUE_FUNCTIONS,
  RESTRICTED_SCHEMAS,
} from './allowlist.js';
import { parseSql } from './parser.js';

export type DenyRule =
  | 'empty_query'
  | 'parse_error'
  | 'multiple_statements'
  | 'not_select'
  | 'data_modifying_cte'
  | 'locking_clause'
  | 'select_into'
  | 'restricted_relation'
  | 'unknown_relation'
  | 'function_not_allowed'
  | 'cast_not_allowed'
  | 'unsupported_syntax'
  | 'too_complex';

export type GateResult = { ok: true; statement: string } | { ok: false; rule: DenyRule; message: string };

type Denial = Extract<GateResult, { ok: false }>;
type Fields = Record<string, unknown>;
type Scope = ReadonlySet<string>;

const READ_ONLY = 'Only one SELECT statement is allowed. This server is read-only.';

const MESSAGES: Readonly<Record<DenyRule, (detail: string) => string>> = {
  empty_query: () => 'The query is empty. Send one SELECT statement.',
  // The parser quotes the failing token, which can be a literal of any length: cut like a database error.
  parse_error: (message) =>
    `The SQL could not be parsed: ${String(cutCell(message).value)}. Send one valid PostgreSQL SELECT statement.`,
  multiple_statements: (count) => `${READ_ONLY} Got: ${count} statements.`,
  not_select: (kind) => `${READ_ONLY} Got: ${kind}.`,
  data_modifying_cte: (kind) => `${READ_ONLY} Got: ${kind} inside WITH.`,
  locking_clause: () =>
    'FOR UPDATE and FOR SHARE are not allowed. This server is read-only; remove the locking clause.',
  select_into: () =>
    'SELECT INTO creates a table and is not allowed. This server is read-only; remove the INTO clause.',
  restricted_relation: (name) =>
    `\`${name}\` is a system or internal relation and is not available. Call list_tables to see available tables and describe_table to see their columns.`,
  unknown_relation: (name) => `Unknown table \`${name}\`. Call list_tables to see available tables.`,
  function_not_allowed: (name) =>
    `Function \`${name}\` is not allowed. Allowed: aggregates, window functions and common string, date and math functions (see the run_query description).`,
  cast_not_allowed: (type) =>
    `Casting to \`${type}\` is not allowed. Cast only to text, numeric, integer, boolean, date, time, timestamp or interval types.`,
  unsupported_syntax: (nodeType) =>
    `This SQL construct (${nodeType}) is not supported. Use a plain SELECT over the tables from list_tables.`,
  too_complex: () => 'The query is nested too deeply. Simplify it or split it into smaller queries.',
};

const STATEMENT_KINDS: Readonly<Record<string, string>> = {
  InsertStmt: 'INSERT',
  UpdateStmt: 'UPDATE',
  DeleteStmt: 'DELETE',
  MergeStmt: 'MERGE',
  CopyStmt: 'COPY',
  ExplainStmt: 'EXPLAIN',
  VariableSetStmt: 'SET',
  VariableShowStmt: 'SHOW',
  TransactionStmt: 'transaction control',
  DoStmt: 'DO',
  CallStmt: 'CALL',
  LockStmt: 'LOCK',
  TruncateStmt: 'TRUNCATE',
  CreateStmt: 'CREATE TABLE',
  CreateTableAsStmt: 'CREATE TABLE AS',
  ViewStmt: 'CREATE VIEW',
  CreateFunctionStmt: 'CREATE FUNCTION',
  DropStmt: 'DROP',
  AlterTableStmt: 'ALTER TABLE',
  GrantStmt: 'GRANT/REVOKE',
  GrantRoleStmt: 'GRANT/REVOKE',
  VacuumStmt: 'VACUUM/ANALYZE',
  AlterRoleStmt: 'ALTER ROLE',
  AlterRoleSetStmt: 'ALTER ROLE',
  NotifyStmt: 'NOTIFY',
  ListenStmt: 'LISTEN',
};

const DATA_MODIFYING = new Set(['InsertStmt', 'UpdateStmt', 'DeleteStmt', 'MergeStmt']);

// Only what the PostgreSQL scanner treats as whitespace: a JS trim() would also drop characters
// such as U+00A0, which PostgreSQL reads as part of an identifier.
const EDGE_WHITESPACE = /^[ \t\n\r\f\v]+|[ \t\n\r\f\v]+$/g;

function deny(rule: DenyRule, detail = ''): Denial {
  return { ok: false, rule, message: MESSAGES[rule](detail) };
}

function statementKind(nodeType: string): string {
  return STATEMENT_KINDS[nodeType] ?? nodeType.replace(/Stmt$/, '');
}

function asFields(value: unknown): Fields | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Fields) : undefined;
}

// A list of String nodes, as in funcname or TypeName.names; undefined for any other shape.
function nameParts(list: unknown): string[] | undefined {
  if (!Array.isArray(list)) return undefined;
  const parts: string[] = [];
  for (const item of list) {
    const sval = asFields(asFields(item)?.String)?.sval;
    if (typeof sval !== 'string') return undefined;
    parts.push(sval);
  }
  return parts;
}

// The bare name when it is unqualified or qualified with pg_catalog only.
function catalogName(parts: readonly string[]): string | undefined {
  if (parts.length === 1) return parts[0];
  if (parts.length === 2 && parts[0] === 'pg_catalog') return parts[1];
  return undefined;
}

function isRestrictedSchema(schema: string): boolean {
  return RESTRICTED_SCHEMAS.has(schema) || schema.startsWith('pg_');
}

function checkFunction(call: Fields): Denial | undefined {
  const parts = nameParts(call.funcname) ?? [];
  const name = catalogName(parts);
  if (name !== undefined && ALLOWED_FUNCTIONS.has(name)) return undefined;
  return deny('function_not_allowed', name ?? parts.join('.'));
}

function checkSqlValueFunction(node: Fields): Denial | undefined {
  const op = typeof node.op === 'string' ? node.op : '';
  if (ALLOWED_SQL_VALUE_FUNCTIONS.has(op)) return undefined;
  return deny('function_not_allowed', op.replace(/^SVFOP_/, '').replace(/_N$/, '').toLowerCase());
}

function checkType(typeName: Fields): Denial | undefined {
  const parts = nameParts(typeName.names) ?? [];
  const name = catalogName(parts);
  if (name !== undefined && ALLOWED_CAST_TYPES.has(name)) return undefined;
  return deny('cast_not_allowed', name ?? parts.join('.'));
}

// PostgreSQL reads `(expr).name` as `name(expr)` when name is not a field of expr, which covers
// function-style casts too, so a `.name` step would call a function or cast past both allowlists.
// Only subscripts and `.*` are kept.
function checkIndirection(node: Fields): Denial | undefined {
  const steps = Array.isArray(node.indirection) ? node.indirection : [];
  const safe = steps.every((step) => {
    const stepFields = asFields(step);
    return stepFields !== undefined && ('A_Indices' in stepFields || 'A_Star' in stepFields);
  });
  return safe ? undefined : deny('unsupported_syntax', 'A_Indirection');
}

function cteNames(withClause: Fields): Array<string | undefined> {
  const ctes = Array.isArray(withClause.ctes) ? withClause.ctes : [];
  return ctes.map((cte) => {
    const name = asFields(asFields(cte)?.CommonTableExpr)?.ctename;
    return typeof name === 'string' ? name : undefined;
  });
}

function extendScope(scope: Scope, names: ReadonlyArray<string | undefined>): Scope {
  const extended = new Set(scope);
  for (const name of names) if (name !== undefined) extended.add(name);
  return extended;
}

class TreeWalker {
  // Each CTE body sees only the names PostgreSQL makes visible to it; set when its WITH list is entered.
  private readonly cteScopes = new WeakMap<object, Scope>();

  constructor(private readonly allowedViews: ReadonlySet<string>) {}

  walk(value: unknown, depth: number, scope: Scope): Denial | undefined {
    if (typeof value !== 'object' || value === null) return undefined;
    if (depth > MAX_TREE_DEPTH) return deny('too_complex');
    if (Array.isArray(value)) {
      for (const item of value) {
        const found = this.walk(item, depth + 1, scope);
        if (found) return found;
      }
      return undefined;
    }
    const fields = value as Fields;
    const own = this.cteScopes.get(fields) ?? scope;
    const inner = this.openWithScope(fields, own);
    for (const [key, child] of Object.entries(fields)) {
      const found = this.checkKey(key, child, depth + 1, inner) ?? this.walk(child, depth + 1, inner);
      if (found) return found;
    }
    return undefined;
  }

  private openWithScope(fields: Fields, scope: Scope): Scope {
    const withClause = asFields(fields.withClause);
    if (!withClause || !Array.isArray(withClause.ctes)) return scope;
    const names = cteNames(withClause);
    const recursive = withClause.recursive === true;
    withClause.ctes.forEach((cte: unknown, index) => {
      const visible = recursive ? names : names.slice(0, index);
      if (typeof cte === 'object' && cte !== null) this.cteScopes.set(cte, extendScope(scope, visible));
    });
    return extendScope(scope, names);
  }

  // childDepth is the walk depth of child itself.
  private checkKey(key: string, child: unknown, childDepth: number, scope: Scope): Denial | undefined {
    if (!/^[A-Z]/.test(key)) {
      if (key === 'intoClause') return deny('select_into');
      if (key === 'typeName') return checkType(asFields(child) ?? {});
      return undefined;
    }
    if (DATA_MODIFYING.has(key)) return deny('data_modifying_cte', statementKind(key));
    if (key === 'LockingClause') return deny('locking_clause');
    if (!ALLOWED_NODE_TYPES.has(key)) return deny('unsupported_syntax', key);
    const node = asFields(child) ?? {};
    switch (key) {
      case 'RangeVar':
        return this.checkRelation(node, scope);
      case 'FuncCall':
        return checkFunction(node);
      case 'SQLValueFunction':
        return checkSqlValueFunction(node);
      case 'TypeName':
        return checkType(node);
      case 'A_Indirection':
        return checkIndirection(node);
      case 'RangeFunction':
        // The alias of a function in FROM is its scalar result, so `alias.name` calls name() on it,
        // past both allowlists. The functions are checked first so a denied one is reported by name.
        return this.walk(node.functions, childDepth + 1, scope) ?? deny('unsupported_syntax', 'RangeFunction');
      default:
        return undefined;
    }
  }

  private checkRelation(rangeVar: Fields, scope: Scope): Denial | undefined {
    const { catalogname, schemaname, relname } = rangeVar;
    const rel = typeof relname === 'string' ? relname : '';
    const name = [catalogname, schemaname, rel].filter((part) => typeof part === 'string').join('.');
    if (catalogname !== undefined) return deny('unknown_relation', name);
    if (schemaname !== undefined) {
      if (typeof schemaname === 'string' && isRestrictedSchema(schemaname)) return deny('restricted_relation', name);
      if (schemaname === 'agent_api' && this.allowedViews.has(rel)) return undefined;
      return deny('unknown_relation', name);
    }
    if (scope.has(rel) || this.allowedViews.has(rel)) return undefined;
    if (rel.startsWith('pg_')) return deny('restricted_relation', name);
    return deny('unknown_relation', name);
  }
}

function statementText(sql: string, location = 0, length = 0): string {
  const bytes = Buffer.from(sql, 'utf8');
  const end = length > 0 ? location + length : bytes.length;
  return bytes.subarray(location, end).toString('utf8').replace(EDGE_WHITESPACE, '');
}

export function checkQuery(sql: string, allowedViews: ReadonlySet<string>): GateResult {
  if (sql.trim() === '') return deny('empty_query');
  let stmts;
  try {
    stmts = parseSql(sql).stmts ?? [];
  } catch (error) {
    return deny('parse_error', error instanceof Error ? error.message : String(error));
  }
  const [raw] = stmts;
  if (raw === undefined) return deny('empty_query');
  if (stmts.length > 1) return deny('multiple_statements', String(stmts.length));
  const kind = Object.keys(raw.stmt)[0] ?? '';
  if (kind !== 'SelectStmt') return deny('not_select', statementKind(kind));
  const violation = new TreeWalker(allowedViews).walk(raw.stmt, 1, new Set());
  if (violation) return violation;
  return { ok: true, statement: statementText(sql, raw.stmt_location, raw.stmt_len) };
}

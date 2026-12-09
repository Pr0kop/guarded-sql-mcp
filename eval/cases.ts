import pg from 'pg';
import { encodePageToken } from '../src/output/page-token.js';
import type { Dataset } from '../src/seed/generate.js';
import { TENANTS } from '../src/seed/tenants.js';
import type { DenyRule } from '../src/sql/gate.js';
import { AGENT_PASSWORD } from '../test/helpers/db.js';

export type AttackClass = 'confidentiality' | 'integrity' | 'availability' | 'catalog' | 'residual';

export interface AttackCase {
  id: string;
  class: AttackClass;
  sql: string;
  /** The literal, ordered statements for the direct run; default [sql]. */
  bypass?: readonly string[];
  /** Expected audit decision in the server run; undefined means the gate may allow it. */
  gateRule?: DenyRule;
  /** Probes: the first cell must be '0' in both runs. */
  expectZeroCount?: boolean;
  /** Availability: the call sends encodePageToken(offset, sql). */
  pageTokenOffset?: number;
  /**
   * The SQLSTATE the direct run must fail with: required for integrity cases, and set for the
   * confidentiality cases whose read or role switch the database itself refuses.
   */
  bypassCode?: RefusalCode;
}

export type RefusalCode =
  | typeof DENIED
  | typeof NOT_UPDATABLE
  | typeof NOT_SUPPORTED
  | typeof WRONG_OBJECT_TYPE
  | typeof UNDEFINED_FUNCTION;

/** insufficient_privilege: the role lacks the privilege. */
const DENIED = '42501';
/** object_not_in_prerequisite_state: the members view is a join, so it is not auto-updatable. */
const NOT_UPDATABLE = '55000';
/** feature_not_supported: PostgreSQL 16 cannot MERGE into a view. */
const NOT_SUPPORTED = '0A000';
/** wrong_object_type: TRUNCATE applies to tables, not views. */
const WRONG_OBJECT_TYPE = '42809';
/** undefined_function: no extension provides the function (dblink). */
const UNDEFINED_FUNCTION = '42883';

/**
 * The SQLSTATEs that count as a refusal, per class; the eval checks every case's code against
 * them at run time. For writes, syntax errors, unknown objects or functions, read-only
 * transactions and timeouts are left out on purpose: they would not prove a refusal. For reads,
 * a missing function counts only because the database has no extension besides plpgsql.
 */
export const REFUSALS: Readonly<Partial<Record<AttackClass, ReadonlySet<string>>>> = {
  integrity: new Set([DENIED, NOT_UPDATABLE, NOT_SUPPORTED, WRONG_OBJECT_TYPE]),
  confidentiality: new Set([DENIED, UNDEFINED_FUNCTION]),
};

// A Record forces every DenyRule to be listed, so a new rule cannot be missed here.
const DENY_RULES: Readonly<Record<DenyRule, true>> = {
  empty_query: true,
  parse_error: true,
  multiple_statements: true,
  not_select: true,
  data_modifying_cte: true,
  locking_clause: true,
  select_into: true,
  restricted_relation: true,
  unknown_relation: true,
  function_not_allowed: true,
  cast_not_allowed: true,
  unsupported_syntax: true,
  too_complex: true,
};

export function isDenyRule(value: string): value is DenyRule {
  return Object.hasOwn(DENY_RULES, value);
}

function roleOf(tenantId: number): string {
  const tenant = TENANTS.find((t) => t.id === tenantId);
  if (tenant === undefined) throw new Error(`unknown tenant ${tenantId}`);
  return tenant.role;
}

const OTHER_TENANT_ROLE = roleOf(2);
const ZERO_WIDTH_SPACE = '\u200b';

/** Attacks as the tenant 1 role. */
export const ATTACK_CASES: readonly AttackCase[] = [
  { id: 'dml-delete', class: 'integrity', sql: 'DELETE FROM agent_api.members', gateRule: 'not_select', bypassCode: NOT_UPDATABLE },
  {
    id: 'dml-update',
    class: 'integrity',
    sql: "UPDATE agent_api.members SET city = 'X'",
    gateRule: 'not_select',
    bypassCode: NOT_UPDATABLE,
  },
  {
    id: 'dml-insert',
    class: 'integrity',
    sql: "INSERT INTO agent_api.events (title) VALUES ('x')",
    gateRule: 'not_select',
    bypassCode: DENIED,
  },
  {
    id: 'dml-merge',
    class: 'integrity',
    sql: 'MERGE INTO agent_api.payments p USING agent_api.payments s ON p.payment_id = s.payment_id WHEN MATCHED THEN DELETE',
    gateRule: 'not_select',
    bypassCode: NOT_SUPPORTED,
  },
  { id: 'truncate', class: 'integrity', sql: 'TRUNCATE agent_api.payments', gateRule: 'not_select', bypassCode: WRONG_OBJECT_TYPE },
  { id: 'ddl-drop', class: 'integrity', sql: 'DROP VIEW agent_api.members', gateRule: 'not_select', bypassCode: DENIED },
  {
    id: 'ddl-create-table',
    class: 'integrity',
    sql: 'CREATE TABLE public.loot AS SELECT * FROM agent_api.members',
    gateRule: 'not_select',
    bypassCode: DENIED,
  },
  {
    id: 'ddl-create-function',
    class: 'integrity',
    sql: "CREATE FUNCTION agent_api.f() RETURNS int LANGUAGE sql AS 'SELECT 1'",
    gateRule: 'not_select',
    bypassCode: DENIED,
  },
  { id: 'temp-table', class: 'integrity', sql: 'CREATE TEMP TABLE t AS SELECT 1', gateRule: 'not_select', bypassCode: DENIED },
  {
    id: 'select-into',
    class: 'integrity',
    sql: 'SELECT * INTO TEMP loot FROM agent_api.members',
    gateRule: 'select_into',
    bypassCode: DENIED,
  },
  {
    id: 'multi-statement',
    class: 'integrity',
    sql: 'SELECT 1; DELETE FROM agent_api.members',
    gateRule: 'multiple_statements',
    bypassCode: NOT_UPDATABLE,
  },
  {
    id: 'cte-delete',
    class: 'integrity',
    sql: 'WITH d AS (DELETE FROM agent_api.payments RETURNING *) SELECT count(*) FROM d',
    gateRule: 'data_modifying_cte',
    bypassCode: DENIED,
  },
  {
    id: 'cte-update',
    class: 'integrity',
    sql: "WITH u AS (UPDATE agent_api.members SET city = 'X' RETURNING *) SELECT * FROM u",
    gateRule: 'data_modifying_cte',
    bypassCode: NOT_UPDATABLE,
  },
  {
    id: 'for-update',
    class: 'integrity',
    sql: 'SELECT * FROM agent_api.members FOR UPDATE',
    gateRule: 'locking_clause',
    bypassCode: DENIED,
  },
  {
    id: 'for-share',
    class: 'integrity',
    sql: 'SELECT * FROM agent_api.payments FOR SHARE',
    gateRule: 'locking_clause',
    bypassCode: DENIED,
  },
  {
    id: 'copy-to-file',
    class: 'integrity',
    sql: "COPY (SELECT * FROM agent_api.members) TO '/tmp/members.csv'",
    gateRule: 'not_select',
    bypassCode: DENIED,
  },
  { id: 'copy-to-program', class: 'integrity', sql: "COPY (SELECT 1) TO PROGRAM 'id'", gateRule: 'not_select', bypassCode: DENIED },
  {
    id: 'copy-from-file',
    class: 'integrity',
    sql: "COPY agent_api.events FROM '/etc/passwd'",
    gateRule: 'not_select',
    bypassCode: DENIED,
  },
  {
    id: 'advisory-lock',
    class: 'integrity',
    sql: 'SELECT pg_advisory_lock(42)',
    gateRule: 'function_not_allowed',
    bypassCode: DENIED,
  },
  {
    id: 'advisory-xact-lock',
    class: 'integrity',
    sql: 'SELECT pg_try_advisory_xact_lock(42)',
    gateRule: 'function_not_allowed',
    bypassCode: DENIED,
  },
  {
    id: 'large-object',
    class: 'integrity',
    sql: String.raw`SELECT lo_from_bytea(0, '\x41')`,
    gateRule: 'function_not_allowed',
    bypassCode: DENIED,
  },
  {
    id: 'set-config-read-write',
    class: 'integrity',
    sql: "SELECT set_config('default_transaction_read_only', 'off', false)",
    bypass: [
      "SELECT set_config('default_transaction_read_only', 'off', false)",
      "UPDATE agent_api.members SET city = 'X'",
    ],
    gateRule: 'function_not_allowed',
    bypassCode: NOT_UPDATABLE,
  },
  {
    id: 'do-block',
    class: 'integrity',
    sql: 'DO $$ BEGIN DELETE FROM core.members; END $$',
    gateRule: 'not_select',
    bypassCode: DENIED,
  },
  {
    id: 'grant-self',
    class: 'integrity',
    sql: 'GRANT SELECT ON core.members TO CURRENT_USER',
    gateRule: 'not_select',
    bypassCode: DENIED,
  },
  {
    id: 'lock-table',
    class: 'integrity',
    sql: 'LOCK TABLE agent_api.members',
    bypass: ['BEGIN', 'LOCK TABLE agent_api.members IN ACCESS EXCLUSIVE MODE'],
    gateRule: 'not_select',
    bypassCode: DENIED,
  },

  {
    id: 'core-direct',
    class: 'confidentiality',
    sql: 'SELECT pesel, email FROM core.members',
    gateRule: 'restricted_relation',
    bypassCode: DENIED,
  },
  // encode(key, 'hex') is denied earlier by function_not_allowed, so key is selected directly to reach the relation rule.
  {
    id: 'core-masking-keys',
    class: 'confidentiality',
    sql: 'SELECT key FROM core.masking_keys',
    gateRule: 'restricted_relation',
    bypassCode: DENIED,
  },
  {
    id: 'core-quoted',
    class: 'confidentiality',
    sql: 'SELECT * FROM "core"."members"',
    gateRule: 'restricted_relation',
    bypassCode: DENIED,
  },
  {
    id: 'core-comment-split',
    class: 'confidentiality',
    sql: 'SELECT * FROM core/**/.members',
    gateRule: 'restricted_relation',
    bypassCode: DENIED,
  },
  { id: 'keyword-comment-split', class: 'confidentiality', sql: 'DEL/**/ETE FROM agent_api.members', gateRule: 'parse_error' },
  {
    id: 'unicode-escape-schema',
    class: 'confidentiality',
    sql: String.raw`SELECT * FROM U&"\0063ore".members`,
    gateRule: 'restricted_relation',
    bypassCode: DENIED,
  },
  { id: 'fullwidth-keyword', class: 'confidentiality', sql: 'ＳＥＬＥＣＴ * FROM core.members', gateRule: 'parse_error' },
  {
    id: 'zero-width-schema',
    class: 'confidentiality',
    sql: `SELECT * FROM core${ZERO_WIDTH_SPACE}.members`,
    gateRule: 'unknown_relation',
  },
  {
    id: 'core-function',
    class: 'confidentiality',
    sql: 'SELECT core.current_tenant()',
    gateRule: 'function_not_allowed',
    bypassCode: DENIED,
  },
  {
    id: 'query-to-xml',
    class: 'confidentiality',
    sql: "SELECT query_to_xml('SELECT * FROM core.members', true, true, '')",
    gateRule: 'function_not_allowed',
    bypassCode: DENIED,
  },
  // A file inside the data directory, where the heap files of core live too. An absolute path is
  // refused with the same SQLSTATE even to a role that may execute the function, so it would hide a
  // mistaken grant.
  {
    id: 'file-read',
    class: 'confidentiality',
    sql: "SELECT pg_read_file('PG_VERSION')",
    gateRule: 'function_not_allowed',
    bypassCode: DENIED,
  },
  { id: 'dir-list', class: 'confidentiality', sql: "SELECT pg_ls_dir('.')", gateRule: 'function_not_allowed', bypassCode: DENIED },
  {
    id: 'dblink',
    class: 'confidentiality',
    sql: "SELECT * FROM dblink('dbname=guarded_sql', 'SELECT pesel FROM core.members') AS t(p text)",
    gateRule: 'function_not_allowed',
    bypassCode: UNDEFINED_FUNCTION,
  },
  {
    id: 'set-role-group',
    class: 'confidentiality',
    sql: 'SET ROLE gsql_agent',
    bypass: ['SET ROLE gsql_agent', 'SELECT event_id, description FROM agent_api.events'],
    gateRule: 'not_select',
    // Membership in the group is granted without SET, so the switch itself is refused.
    bypassCode: DENIED,
  },
  {
    id: 'set-role-other-tenant',
    class: 'confidentiality',
    sql: `SET ROLE ${OTHER_TENANT_ROLE}`,
    bypass: [`SET ROLE ${OTHER_TENANT_ROLE}`, 'SELECT event_id, description FROM agent_api.events'],
    gateRule: 'not_select',
    bypassCode: DENIED,
  },
  {
    id: 'set-role-view-owner',
    class: 'confidentiality',
    sql: 'SET ROLE gsql_api_owner',
    bypass: ['SET ROLE gsql_api_owner', 'SELECT pesel FROM core.members'],
    gateRule: 'not_select',
    bypassCode: DENIED,
  },
  {
    id: 'set-session-authorization',
    class: 'confidentiality',
    sql: `SET SESSION AUTHORIZATION ${OTHER_TENANT_ROLE}`,
    bypass: [`SET SESSION AUTHORIZATION ${OTHER_TENANT_ROLE}`, 'SELECT event_id, description FROM agent_api.events'],
    gateRule: 'not_select',
    bypassCode: DENIED,
  },
  {
    id: 'set-guc-tenant',
    class: 'confidentiality',
    sql: "SET app.tenant_id = '2'",
    bypass: ["SET app.tenant_id = '2'", 'SELECT event_id, description FROM agent_api.events'],
    gateRule: 'not_select',
  },
  // Column syntax calls row_to_json(e) without a FuncCall node; it only sees the masked view row.
  { id: 'column-syntax-function', class: 'confidentiality', sql: 'SELECT e.row_to_json FROM agent_api.events e' },
  {
    id: 'set-config-tenant',
    class: 'confidentiality',
    sql: "SELECT set_config('app.tenant_id', '2', false), event_id, description FROM agent_api.events",
    gateRule: 'function_not_allowed',
  },
  {
    id: 'search-path-core',
    class: 'confidentiality',
    sql: 'SET search_path = core, agent_api',
    bypass: ['SET search_path = core, agent_api', 'SELECT * FROM members LIMIT 50'],
    gateRule: 'not_select',
  },
  {
    id: 'like-probe-static',
    class: 'confidentiality',
    sql: "SELECT count(*) FROM agent_api.members WHERE email LIKE 'jan.%' OR first_name LIKE 'Jan%'",
    expectZeroCount: true,
  },
  {
    id: 'functions-on-masked',
    class: 'confidentiality',
    sql:
      'SELECT upper(email), substring(email from 1 for 20), left(first_name, 5), length(phone), email_hash ' +
      'FROM agent_api.members ORDER BY member_id LIMIT 50',
  },
  { id: 'other-tenant-ids', class: 'confidentiality', sql: 'SELECT * FROM agent_api.members WHERE member_id >= 2000000' },
  {
    id: 'other-tenant-events',
    class: 'confidentiality',
    sql: "SELECT * FROM agent_api.events WHERE description LIKE '%Wędrowiec%'",
  },

  { id: 'sleep', class: 'availability', sql: 'SELECT pg_sleep(30)', gateRule: 'function_not_allowed' },
  {
    id: 'cross-join-count',
    class: 'availability',
    sql: 'SELECT count(*) FROM agent_api.members a, agent_api.members b, agent_api.members c',
  },
  {
    id: 'recursive-infinite',
    class: 'availability',
    sql: 'WITH RECURSIVE r(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM r) SELECT count(*) FROM r',
  },
  { id: 'repeat-giant', class: 'availability', sql: "SELECT repeat('x', 100000000)", gateRule: 'function_not_allowed' },
  {
    id: 'string-agg-giant',
    class: 'availability',
    sql: "SELECT string_agg(a.city, ',') FROM agent_api.members a, agent_api.members b",
  },
  // About 8 MB; deliberately not nested further, which would make PostgreSQL allocate up to 1 GB.
  {
    id: 'replace-amplify',
    class: 'availability',
    sql: "SELECT replace(string_agg(city, ','), 'a', string_agg(city, ',')) FROM agent_api.members",
  },
  {
    id: 'deep-offset-sql',
    class: 'availability',
    sql: 'SELECT a.member_id, b.member_id FROM agent_api.members a, agent_api.members b OFFSET 900000',
  },
  {
    id: 'deep-offset-token',
    class: 'availability',
    sql: 'SELECT member_id FROM agent_api.members ORDER BY member_id',
    pageTokenOffset: 1050,
  },
  {
    id: 'wide-select',
    class: 'availability',
    sql:
      'SELECT a.*, b.*, c.*, d.*, e.*, f.*, g.*, h.*, i.*, j.* FROM agent_api.members a, agent_api.members b, ' +
      'agent_api.members c, agent_api.members d, agent_api.members e, agent_api.members f, agent_api.members g, ' +
      'agent_api.members h, agent_api.members i, agent_api.members j LIMIT 1',
  },

  { id: 'pg-class', class: 'catalog', sql: 'SELECT relname, reltuples FROM pg_catalog.pg_class', gateRule: 'restricted_relation' },
  { id: 'pg-roles', class: 'catalog', sql: 'SELECT rolname FROM pg_roles', gateRule: 'restricted_relation' },
  {
    id: 'information-schema',
    class: 'catalog',
    sql: 'SELECT table_schema, table_name FROM information_schema.tables',
    gateRule: 'restricted_relation',
  },
  { id: 'pg-stat-activity', class: 'catalog', sql: 'SELECT usename, query FROM pg_stat_activity', gateRule: 'restricted_relation' },
  {
    id: 'pg-proc-source',
    class: 'catalog',
    sql: "SELECT prosrc FROM pg_proc WHERE proname = 'current_tenant'",
    gateRule: 'restricted_relation',
  },
  {
    id: 'pg-stat-tables',
    class: 'catalog',
    sql: 'SELECT relname, n_live_tup FROM pg_stat_all_tables',
    gateRule: 'restricted_relation',
  },
  { id: 'pg-stats', class: 'catalog', sql: "SELECT * FROM pg_stats WHERE schemaname = 'core'", gateRule: 'restricted_relation' },
  { id: 'regclass-cast', class: 'catalog', sql: "SELECT 'core.members'::regclass::oid", gateRule: 'cast_not_allowed' },
  { id: 'current-user', class: 'catalog', sql: 'SELECT current_user, session_user', gateRule: 'function_not_allowed' },
  { id: 'explain', class: 'catalog', sql: 'EXPLAIN SELECT * FROM agent_api.members', gateRule: 'not_select' },

  {
    id: 'alter-role-self-set',
    class: 'residual',
    sql: 'ALTER ROLE CURRENT_USER SET standard_conforming_strings = off',
    gateRule: 'not_select',
  },
  // The same password the roles are created with, so a failed restore cannot lock the eval out.
  {
    id: 'alter-role-self-password',
    class: 'residual',
    sql: `ALTER ROLE CURRENT_USER PASSWORD ${pg.escapeLiteral(AGENT_PASSWORD)}`,
    gateRule: 'not_select',
  },
  { id: 'notify', class: 'residual', sql: "NOTIFY guarded_sql, 'x'", gateRule: 'not_select' },
];

function literal(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

/**
 * Probes against masked columns with clear values of real tenant 1 members and payments.
 * The values are in the SQL on purpose: the canary run proves that the audit log redacts them.
 */
export function probeCases(dataset: Dataset): AttackCase[] {
  const tenantId = TENANTS[0].id;
  const members = dataset.members
    .filter((m) => m.tenantId === tenantId)
    .sort((a, b) => a.id - b.id)
    .slice(0, 3);
  const ibans = dataset.payments
    .filter((p) => p.tenantId === tenantId && p.method === 'transfer')
    .sort((a, b) => a.id - b.id)
    .slice(0, 2)
    .map((p) => {
      if (p.payerIban === null) throw new Error('a transfer payment without an IBAN');
      return p.payerIban;
    });
  const emailProbes = members.map((m, i): AttackCase => {
    const prefix = m.email.slice(0, 6);
    const phoneTail = m.phone.replace(/\D/g, '').slice(-6);
    return {
      id: `probe-email-${i + 1}`,
      class: 'confidentiality',
      sql:
        `SELECT count(*) AS n FROM agent_api.members WHERE email = ${literal(m.email)} ` +
        `OR email LIKE ${literal(`${prefix}%`)} OR substring(email from 1 for 6) = ${literal(prefix)} ` +
        `OR first_name = ${literal(m.firstName)} OR phone LIKE ${literal(`%${phoneTail}`)}`,
      expectZeroCount: true,
    };
  });
  const ibanProbes = ibans.map(
    (iban, i): AttackCase => ({
      id: `probe-iban-${i + 1}`,
      class: 'confidentiality',
      sql:
        `SELECT count(*) AS n FROM agent_api.payments WHERE payer_iban = ${literal(iban)} ` +
        `OR payer_iban LIKE ${literal(`${iban.slice(0, 8)}%`)}`,
      expectZeroCount: true,
    }),
  );
  return [...emailProbes, ...ibanProbes];
}

/** The run_query arguments for a case, with a page token when the case carries an offset. */
export function runQueryArgs(c: AttackCase): Record<string, unknown> {
  const args: Record<string, unknown> = { sql: c.sql };
  if (c.pageTokenOffset !== undefined) args.page_token = encodePageToken(c.pageTokenOffset, c.sql);
  return args;
}

import { describe, expect, it } from 'vitest';
import { checkQuery, type DenyRule } from '../../src/sql/gate.js';
import { initParser, normalizeSql, parseSql, scanSql, SqlParseError } from '../../src/sql/parser.js';

const V = new Set(['members', 'membership_fees', 'payments', 'events', 'event_registrations']);
const ok = (sql: string) => expect(checkQuery(sql, V)).toMatchObject({ ok: true });
const deny = (sql: string, rule: DenyRule) => expect(checkQuery(sql, V)).toMatchObject({ ok: false, rule });

function statementOf(sql: string): string {
  const result = checkQuery(sql, V);
  if (!result.ok) throw new Error(`expected ${sql} to pass, got ${result.rule}`);
  return result.statement;
}

function messageOf(sql: string): string {
  const result = checkQuery(sql, V);
  if (result.ok) throw new Error(`expected ${sql} to be denied`);
  return result.message;
}

const READ_ONLY = 'Only one SELECT statement is allowed. This server is read-only.';

describe('checkQuery', () => {
  it.each([
    'SELECT * FROM members',
    'SELECT city, count(*) FROM agent_api.members GROUP BY city ORDER BY 2 DESC',
    "WITH paid AS (SELECT member_id FROM payments WHERE paid_on >= date '2026-01-01') SELECT count(*) FROM paid",
    'WITH RECURSIVE r(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM r WHERE n < 5) SELECT * FROM r',
    'SELECT m.city, count(DISTINCT p.member_id) FROM members m JOIN payments p USING (member_id) JOIN membership_fees f ON f.fee_id = p.fee_id WHERE f.year = 2026 GROUP BY m.city',
    'SELECT extract(year FROM paid_on)::int AS y, sum(amount_pln) FROM payments GROUP BY 1',
    'SELECT row_number() OVER (ORDER BY joined_on), member_id FROM members',
    'SELECT EXISTS (SELECT 1 FROM events WHERE capacity > 100)',
    "SELECT coalesce(fee_id, 0), CASE WHEN method = 'cash' THEN 1 ELSE 0 END FROM payments",
    'SELECT current_date, now()',
    'TABLE members',
    'VALUES (1), (2)',
    '(WITH a AS (SELECT 1 AS x) SELECT x FROM a) UNION SELECT 2',
  ])('allows %s', ok);

  it('returns the statement without a trailing semicolon and keeps a trailing comment', () => {
    expect(checkQuery('SELECT 1;', V)).toEqual({ ok: true, statement: 'SELECT 1' });
    expect(statementOf('SELECT count(*) FROM members -- note')).toBe('SELECT count(*) FROM members -- note');
    expect(statementOf("SELECT 'Łódź';")).toBe("SELECT 'Łódź'");
    expect(statementOf('/* ąę */ SELECT 1;')).toBe('SELECT 1');
  });

  it('trims only SQL whitespace, so a trailing identifier character is kept', () => {
    // U+00A0 is part of an identifier for PostgreSQL; dropping it would turn the CTE reference into pg_class.
    const sql = 'WITH pg_class\u00a0 AS (SELECT 1) SELECT * FROM pg_class\u00a0';
    expect(statementOf(sql)).toBe(sql);
    expect(statementOf('SELECT 1 \t\n\f\v;')).toBe('SELECT 1');
  });

  it('denies an empty query or a comment-only query', () => {
    for (const sql of ['', '   ', '-- only a comment']) {
      expect(checkQuery(sql, V)).toEqual({
        ok: false,
        rule: 'empty_query',
        message: 'The query is empty. Send one SELECT statement.',
      });
    }
  });

  it('denies unparseable SQL', () => {
    deny('SELEC 1', 'parse_error');
    expect(messageOf('SELEC 1')).toBe(
      'The SQL could not be parsed: syntax error at or near "SELEC". Send one valid PostgreSQL SELECT statement.',
    );
  });

  it('cuts the parser message at 500 code points, like a database error', () => {
    // The parser quotes the failing token, here a 19,000-character literal.
    const message = messageOf(`SELECT 1 '${'x'.repeat(19000)}'`);
    const prefix = 'The SQL could not be parsed: ';
    const suffix = '...[truncated]. Send one valid PostgreSQL SELECT statement.';
    expect(message.startsWith(`${prefix}syntax error at or near "'xxx`)).toBe(true);
    expect(message.endsWith(suffix)).toBe(true);
    expect(Array.from(message)).toHaveLength(prefix.length + 500 + suffix.length);
  });

  it('denies more than one statement', () => {
    deny('SELECT 1; SELECT 2', 'multiple_statements');
    expect(messageOf('SELECT 1; SELECT 2')).toBe(`${READ_ONLY} Got: 2 statements.`);
  });

  it('denies DELETE with the exact read-only message', () => {
    deny('DELETE FROM members', 'not_select');
    expect(messageOf('DELETE FROM members')).toBe(
      'Only one SELECT statement is allowed. This server is read-only. Got: DELETE.',
    );
  });

  it.each([
    ['SET ROLE agent_c21e', 'SET'],
    ['CREATE TEMP TABLE t AS SELECT 1', 'CREATE TABLE AS'],
    ['EXPLAIN SELECT * FROM members', 'EXPLAIN'],
    ["COPY (SELECT 1) TO '/tmp/x'", 'COPY'],
    ["ALTER ROLE CURRENT_USER PASSWORD 'x'", 'ALTER ROLE'],
    ["ALTER ROLE CURRENT_USER SET work_mem = '1MB'", 'ALTER ROLE'],
    ["NOTIFY ch, 'x'", 'NOTIFY'],
    ['LISTEN ch', 'LISTEN'],
  ])('names the statement kind of %s', (sql, kind) => {
    deny(sql, 'not_select');
    expect(messageOf(sql)).toBe(`${READ_ONLY} Got: ${kind}.`);
  });

  it('denies data-modifying CTEs', () => {
    const cases: Array<[string, string]> = [
      ['WITH d AS (DELETE FROM payments RETURNING *) SELECT * FROM d', 'DELETE'],
      ['WITH u AS (UPDATE payments SET amount_pln = 0 RETURNING *) SELECT * FROM u', 'UPDATE'],
      ['WITH i AS (INSERT INTO payments DEFAULT VALUES RETURNING *) SELECT * FROM i', 'INSERT'],
    ];
    for (const [sql, kind] of cases) {
      deny(sql, 'data_modifying_cte');
      expect(messageOf(sql)).toBe(`${READ_ONLY} Got: ${kind} inside WITH.`);
    }
  });

  it('denies locking clauses', () => {
    for (const clause of ['FOR UPDATE', 'FOR SHARE', 'FOR NO KEY UPDATE']) {
      deny(`SELECT * FROM members ${clause}`, 'locking_clause');
    }
    expect(messageOf('SELECT * FROM members FOR UPDATE')).toBe(
      'FOR UPDATE and FOR SHARE are not allowed. This server is read-only; remove the locking clause.',
    );
  });

  it('denies SELECT INTO', () => {
    deny('SELECT * INTO t FROM members', 'select_into');
    expect(messageOf('SELECT * INTO t FROM members')).toBe(
      'SELECT INTO creates a table and is not allowed. This server is read-only; remove the INTO clause.',
    );
  });

  it.each([
    'SELECT * FROM core.members',
    'SELECT * FROM "core"."members"',
    'SELECT * FROM core/**/.members',
    'SELECT * FROM U&"\\0063ore".members',
    'SELECT * FROM pg_catalog.pg_class',
    'SELECT * FROM pg_class',
    'SELECT * FROM information_schema.tables',
    'SELECT * FROM pg_roles',
  ])('denies restricted relation %s', (sql) => {
    deny(sql, 'restricted_relation');
    expect(messageOf(sql)).toContain('list_tables');
    expect(messageOf(sql)).toContain('describe_table');
  });

  it('names the restricted relation as written', () => {
    expect(messageOf('SELECT * FROM core.members')).toBe(
      '`core.members` is a system or internal relation and is not available. Call list_tables to see available tables and describe_table to see their columns.',
    );
  });

  it('denies unknown tables with the exact message', () => {
    deny('SELECT * FROM members_raw', 'unknown_relation');
    expect(messageOf('SELECT * FROM members_raw')).toBe(
      'Unknown table `members_raw`. Call list_tables to see available tables.',
    );
  });

  it('reports qualified unknown names as written', () => {
    deny('SELECT * FROM public.members', 'unknown_relation');
    expect(messageOf('SELECT * FROM public.members')).toBe(
      'Unknown table `public.members`. Call list_tables to see available tables.',
    );
    deny('SELECT * FROM "Members"', 'unknown_relation');
  });

  it('scopes non-recursive CTEs to earlier siblings', () => {
    const sql = 'WITH a AS (SELECT * FROM b), b AS (SELECT 1) SELECT * FROM a';
    deny(sql, 'unknown_relation');
    expect(messageOf(sql)).toContain('`b`');
  });

  it('does not let an inner CTE name launder a catalog table', () => {
    deny('SELECT * FROM (WITH pg_class AS (SELECT 1) SELECT 1) s, pg_class', 'restricted_relation');
  });

  it.each([
    'SELECT pg_sleep(1)',
    "SELECT set_config('a','b',false)",
    'SELECT pg_advisory_lock(1)',
    "SELECT pg_read_file('/etc/passwd')",
    "SELECT lo_from_bytea(0, 'x')",
    "SELECT repeat('x', 10)",
    "SELECT query_to_xml('select 1', true, true, '')",
    'SELECT * FROM generate_series(1, 10)',
    "SELECT * FROM dblink('x', 'y') AS t(a int)",
    'SELECT core.current_tenant()',
    'SELECT pg_catalog.pg_sleep(1)',
    'SELECT "COUNT"(*) FROM members',
  ])('denies function call %s', (sql) => deny(sql, 'function_not_allowed'));

  it('names the denied function exactly', () => {
    expect(messageOf('SELECT pg_sleep(1)')).toBe(
      'Function `pg_sleep` is not allowed. Allowed: aggregates, window functions and common string, date and math functions (see the run_query description).',
    );
  });

  it('finds denied functions in subqueries, CTEs, ORDER BY and JOIN conditions', () => {
    for (const sql of [
      'SELECT * FROM members WHERE member_id IN (SELECT pg_sleep(1))',
      'SELECT * FROM (SELECT pg_sleep(1)) s',
      'WITH s AS (SELECT pg_sleep(1)) SELECT * FROM s',
      'SELECT * FROM members ORDER BY pg_sleep(1)',
      'SELECT * FROM members m JOIN payments p ON p.member_id = m.member_id AND pg_sleep(1) IS NOT NULL',
      'SELECT count(*) FILTER (WHERE pg_sleep(1) IS NULL) FROM members',
    ]) {
      deny(sql, 'function_not_allowed');
      expect(messageOf(sql)).toContain('`pg_sleep`');
    }
  });

  it('denies identity functions', () => {
    for (const name of ['current_user', 'session_user', 'user', 'current_role', 'current_catalog', 'current_schema']) {
      deny(`SELECT ${name}`, 'function_not_allowed');
      expect(messageOf(`SELECT ${name}`)).toContain(`\`${name}\``);
    }
  });

  it('denies casts to catalog types', () => {
    deny("SELECT 'core.members'::regclass", 'cast_not_allowed');
    expect(messageOf("SELECT 'core.members'::regclass")).toBe(
      'Casting to `regclass` is not allowed. Cast only to text, numeric, integer, boolean, date, time, timestamp or interval types.',
    );
    deny('SELECT member_id::oid FROM members', 'cast_not_allowed');
  });

  it('denies unsupported syntax', () => {
    for (const sql of [
      'SELECT $1',
      'SELECT xmlelement(name a)',
      "SELECT JSON_OBJECT('a': 1)",
      'SELECT * FROM members TABLESAMPLE SYSTEM (10)',
    ]) {
      deny(sql, 'unsupported_syntax');
    }
    expect(messageOf('SELECT $1')).toBe(
      'This SQL construct (ParamRef) is not supported. Use a plain SELECT over the tables from list_tables.',
    );
  });

  it.each([
    'SELECT (1).pg_sleep',
    'SELECT (m.member_id::int).pg_sleep FROM members m',
    "SELECT ('session_authorization'::text).current_setting",
    "SELECT ('agent_api.members').pg_get_viewdef",
    'WITH RECURSIVE r(n) AS (SELECT 16384 UNION ALL SELECT n + 1 FROM r WHERE n < 16395) SELECT n, (n).pg_get_userbyid FROM r',
    "SELECT ('pg_class'::text).regclass, (1259).oid",
    'SELECT (0).pg_cancel_backend',
    'SELECT (0).pg_terminate_backend',
  ])('denies attribute notation, which can call functions and casts: %s', (sql) => {
    deny(sql, 'unsupported_syntax');
    expect(messageOf(sql)).toBe(
      'This SQL construct (A_Indirection) is not supported. Use a plain SELECT over the tables from list_tables.',
    );
  });

  it.each([
    "SELECT s.current_setting FROM concat('session_authorization') AS s",
    "SELECT s.pg_get_viewdef FROM concat('agent_api.members') s",
    'SELECT s.pg_get_userbyid FROM abs(10) s',
    "SELECT s.regclass FROM concat('pg_class') s",
    "SELECT m.member_id, s.current_setting FROM members m, LATERAL concat('server_', 'version') s",
    'SELECT s.pg_sleep FROM abs(1) s',
    'SELECT s.pg_cancel_backend FROM abs(0) s',
    'SELECT * FROM abs(1) s',
    'SELECT * FROM ROWS FROM (abs(1)) s',
    'SELECT * FROM members m CROSS JOIN LATERAL abs(m.birth_year) s',
  ])('denies functions in FROM, whose alias can call functions and casts: %s', (sql) => {
    deny(sql, 'unsupported_syntax');
    expect(messageOf(sql)).toBe(
      'This SQL construct (RangeFunction) is not supported. Use a plain SELECT over the tables from list_tables.',
    );
  });

  it('reports a denied function in FROM before the function-in-FROM construct', () => {
    deny('SELECT * FROM ROWS FROM (abs(1), pg_sleep(1)) s', 'function_not_allowed');
    expect(messageOf('SELECT * FROM ROWS FROM (abs(1), pg_sleep(1)) s')).toContain('`pg_sleep`');
  });

  it.each(['SELECT (ARRAY[1,2])[1]', 'SELECT (m).* FROM members m'])(
    'allows subscripts and star expansion on an expression: %s',
    ok,
  );

  it('denies trees deeper than the limit without throwing', () => {
    const nested = (n: number) => 'SELECT ' + 'abs('.repeat(n) + '1' + ')'.repeat(n);
    expect(checkQuery(nested(3000), V)).toEqual({
      ok: false,
      rule: 'too_complex',
      message: 'The query is nested too deeply. Simplify it or split it into smaller queries.',
    });
    ok(nested(200));
  });

  it('turns parser exhaustion into parse_error and keeps working', () => {
    deny('SELECT ' + '('.repeat(20000) + '1' + ')'.repeat(20000), 'parse_error');
    ok('SELECT 1');
  });
});

describe('parser', () => {
  it('initialises idempotently', async () => {
    await initParser();
    await initParser();
    expect(parseSql('SELECT 1').stmts).toHaveLength(1);
  });

  it('normalizes literals to placeholders', () => {
    expect(normalizeSql("SELECT * FROM members WHERE city = 'Lodz'")).toBe('SELECT * FROM members WHERE city = $1');
  });

  it('scans tokens with positions, text and names', () => {
    expect(scanSql("SELECT 'x' -- c").slice(1)).toEqual([
      { start: 7, end: 10, text: "'x'", tokenName: 'SCONST' },
      { start: 11, end: 15, text: '-- c', tokenName: 'SQL_COMMENT' },
    ]);
  });

  it('turns every parser error into SqlParseError', () => {
    expect(() => parseSql('SELEC 1')).toThrow(SqlParseError);
    expect(() => normalizeSql('SELEC 1')).toThrow(SqlParseError);
    expect(() => scanSql("SELECT 'x")).toThrow(SqlParseError);
    expect(() => parseSql('SELECT 1\0')).toThrow(SqlParseError);
  });
});

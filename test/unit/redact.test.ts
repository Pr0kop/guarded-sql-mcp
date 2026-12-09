import { describe, expect, it } from 'vitest';
import { SqlParseError } from '../../src/sql/parser.js';
import { redactSql } from '../../src/sql/redact.js';

describe('redactSql', () => {
  it('replaces literals from the parse tree', () => {
    expect(redactSql("SELECT * FROM agent_api.members WHERE email_hash = 'abc' LIMIT 5")).toBe(
      'SELECT * FROM agent_api.members WHERE email_hash = $1 LIMIT $2',
    );
  });

  it('drops comments', () => {
    expect(redactSql('SELECT /* 85010112345 */ 1 -- note\nFROM agent_api.members')).toBe(
      'SELECT $1 FROM agent_api.members',
    );
  });

  it('replaces constants the normalizer leaves', () => {
    expect(redactSql("COPY (SELECT 1) TO '/tmp/x.csv'")).toBe('COPY (SELECT $1) TO ?');
  });

  it('keeps non-ASCII text aligned', () => {
    expect(redactSql("SELECT 'Łódź' AS miasto -- ąę")).toBe('SELECT $1 AS miasto');
  });

  it('handles every literal form', () => {
    expect(redactSql("SELECT $$secret$$, E'x', U&'\\0041', B'101', X'1F', 1.5")).toBe(
      'SELECT $1, $2, $3, $4, $5, $6',
    );
  });

  it('throws on unparseable SQL', () => {
    expect(() => redactSql('SELEC 1')).toThrow(SqlParseError);
  });

  it('replaces quoted identifiers and keeps unquoted ones', () => {
    expect(redactSql('SELECT 1 AS "Jan Kowalski"')).toBe('SELECT $1 AS "?"');
    expect(redactSql('SELECT "85010112345" FROM agent_api.members')).toBe('SELECT "?" FROM agent_api.members');
    expect(redactSql('SELECT u&"\\0041bc" FROM agent_api.members')).toBe('SELECT "?" FROM agent_api.members');
  });

  it('keeps no quoted identifier text in aliases and column lists', () => {
    const out = redactSql('SELECT 1 FROM t AS "85010112345"("jan@example.com")');
    expect(out).not.toContain('85010112345');
    expect(out).not.toContain('jan@example.com');
    expect(out).toBe('SELECT $1 FROM t AS "?"("?")');
  });

  it('replaces numbers the normalizer leaves, such as type modifiers', () => {
    expect(redactSql('SELECT amount_pln::numeric(85031412, 2) FROM payments')).toBe(
      'SELECT amount_pln::numeric(?, ?) FROM payments',
    );
  });

  it('keeps tokens apart and replaces a constant where a comment had no surrounding space', () => {
    expect(redactSql('SELECT id/* 85010112345 */FROM agent_api.members')).toBe('SELECT id FROM agent_api.members');
    expect(redactSql("COPY (SELECT 1) TO/* x */'/tmp/85010112345.csv'")).toBe('COPY (SELECT $1) TO ?');
  });

  it('keeps unquoted identifiers as written', () => {
    expect(redactSql('SELECT id FROM agent_api.members')).toBe('SELECT id FROM agent_api.members');
  });
});

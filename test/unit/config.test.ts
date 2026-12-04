import { describe, expect, it } from 'vitest';
import {
  ConfigError,
  DEFAULT_ADMIN_URL,
  DEFAULT_AGENT_PASSWORD,
  loadServerConfig,
  loadSetupConfig,
} from '../../src/config.js';

const URL_OK = 'postgres://a:b@localhost:55432/guarded_sql';

describe('loadServerConfig', () => {
  it('reads GSQL_DATABASE_URL and defaults the audit log under the home directory', () =>
    expect(loadServerConfig({ GSQL_DATABASE_URL: URL_OK }, '/home/u')).toEqual({
      databaseUrl: URL_OK,
      auditLogPath: '/home/u/.guarded-sql/audit.jsonl',
    }));

  it('expands a leading ~/ in GSQL_AUDIT_LOG', () =>
    expect(
      loadServerConfig({ GSQL_DATABASE_URL: URL_OK, GSQL_AUDIT_LOG: '~/logs/a.jsonl' }, '/home/u').auditLogPath,
    ).toBe('/home/u/logs/a.jsonl'));

  it('keeps an absolute GSQL_AUDIT_LOG as is', () =>
    expect(
      loadServerConfig({ GSQL_DATABASE_URL: URL_OK, GSQL_AUDIT_LOG: '/var/log/a.jsonl' }, '/home/u').auditLogPath,
    ).toBe('/var/log/a.jsonl'));

  it('treats an empty GSQL_AUDIT_LOG as unset', () =>
    expect(loadServerConfig({ GSQL_DATABASE_URL: URL_OK, GSQL_AUDIT_LOG: '' }, '/home/u').auditLogPath).toBe(
      '/home/u/.guarded-sql/audit.jsonl',
    ));

  it('accepts the postgresql:// scheme', () =>
    expect(loadServerConfig({ GSQL_DATABASE_URL: 'postgresql://a:b@h/db' }, '/h').databaseUrl).toBe(
      'postgresql://a:b@h/db',
    ));

  it('throws ConfigError when GSQL_DATABASE_URL is missing or empty', () => {
    for (const env of [{}, { GSQL_DATABASE_URL: '' }]) {
      expect(() => loadServerConfig(env, '/home/u')).toThrow(ConfigError);
      expect(() => loadServerConfig(env, '/home/u')).toThrow('GSQL_DATABASE_URL is not set');
    }
  });

  it('rejects non-PostgreSQL URLs without echoing them', () => {
    const attempt = () => loadServerConfig({ GSQL_DATABASE_URL: 'mysql://u:s3cret@h/db' }, '/home/u');
    expect(attempt).toThrow(ConfigError);
    try {
      attempt();
    } catch (error) {
      const message = (error as Error).message;
      expect(message).not.toContain('s3cret');
      expect(message).not.toContain('mysql://');
    }
  });
});

describe('loadSetupConfig', () => {
  it('uses the local defaults', () =>
    expect(loadSetupConfig({})).toEqual({
      adminUrl: DEFAULT_ADMIN_URL,
      agentPassword: DEFAULT_AGENT_PASSWORD,
      maskingKey: null,
    }));

  it('reads the admin URL and agent password from the environment', () =>
    expect(loadSetupConfig({ GSQL_ADMIN_URL: URL_OK, GSQL_AGENT_PASSWORD: 'pw' })).toEqual({
      adminUrl: URL_OK,
      agentPassword: 'pw',
      maskingKey: null,
    }));

  it('parses GSQL_MASKING_KEY_HEX', () => {
    const key = loadSetupConfig({ GSQL_MASKING_KEY_HEX: 'ab'.repeat(32) }).maskingKey;
    expect(key).toBeInstanceOf(Buffer);
    expect(key?.length).toBe(32);
  });

  it('rejects a malformed GSQL_MASKING_KEY_HEX without echoing it', () => {
    for (const bad of ['abc', 'zz'.repeat(32)]) {
      const attempt = () => loadSetupConfig({ GSQL_MASKING_KEY_HEX: bad });
      expect(attempt).toThrow(ConfigError);
      expect(attempt).toThrow('64 hex characters');
      try {
        attempt();
      } catch (error) {
        expect((error as Error).message).not.toContain(bad);
      }
    }
  });
});

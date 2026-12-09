import { afterEach, expect, it, vi } from 'vitest';
import { DEFAULT_ADMIN_URL, DEFAULT_AGENT_PASSWORD } from '../../src/config.js';

// The helper reads the environment when it is imported, so each case imports a fresh copy.
async function helperSettings(env: Record<string, string>): Promise<{ adminUrl: string; agentPassword: string }> {
  vi.stubEnv('GSQL_ADMIN_URL', undefined);
  vi.stubEnv('GSQL_AGENT_PASSWORD', undefined);
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
  vi.resetModules();
  const { ADMIN_URL, AGENT_PASSWORD } = await import('../helpers/db.js');
  return { adminUrl: ADMIN_URL, agentPassword: AGENT_PASSWORD };
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

it('falls back to the defaults when GSQL_ADMIN_URL and GSQL_AGENT_PASSWORD are unset', async () => {
  expect(await helperSettings({})).toEqual({ adminUrl: DEFAULT_ADMIN_URL, agentPassword: DEFAULT_AGENT_PASSWORD });
});

it('treats an empty GSQL_ADMIN_URL or GSQL_AGENT_PASSWORD as unset, like setup does', async () => {
  expect(await helperSettings({ GSQL_ADMIN_URL: '', GSQL_AGENT_PASSWORD: '' })).toEqual({
    adminUrl: DEFAULT_ADMIN_URL,
    agentPassword: DEFAULT_AGENT_PASSWORD,
  });
});

it('uses non-empty values as given', async () => {
  const adminUrl = 'postgres://gsql_admin:other@localhost:55432/guarded_sql';
  expect(await helperSettings({ GSQL_ADMIN_URL: adminUrl, GSQL_AGENT_PASSWORD: 'other' })).toEqual({
    adminUrl,
    agentPassword: 'other',
  });
});

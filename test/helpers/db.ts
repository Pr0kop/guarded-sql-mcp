import { createHash } from 'node:crypto';
import pg from 'pg';
import { loadSetupConfig } from '../../src/config.js';
import { DEFAULT_SEED, generateDataset, type Dataset } from '../../src/seed/generate.js';
import type { AgentRole } from '../../src/seed/tenants.js';

// The same rules as setup (an empty value counts as unset). Only these two variables are passed,
// so the masking key setting plays no part here.
const SETUP_CONFIG = loadSetupConfig({
  GSQL_ADMIN_URL: process.env.GSQL_ADMIN_URL,
  GSQL_AGENT_PASSWORD: process.env.GSQL_AGENT_PASSWORD,
});
export const ADMIN_URL: string = SETUP_CONFIG.adminUrl;
export const AGENT_PASSWORD: string = SETUP_CONFIG.agentPassword;
export const TEST_MASKING_KEY: Buffer = createHash('sha256').update('guarded-sql test masking key').digest();
export const DATASET: Dataset = generateDataset(DEFAULT_SEED);

export function agentUrl(role: AgentRole, database?: string): string {
  const url = new URL(ADMIN_URL);
  if (database !== undefined) {
    url.pathname = `/${database}`;
  }
  url.username = role;
  url.password = AGENT_PASSWORD;
  return url.toString();
}

async function withClient<T>(connectionString: string, fn: (c: pg.Client) => Promise<T>, init?: string): Promise<T> {
  const client = new pg.Client({ connectionString });
  await client.connect();
  try {
    if (init !== undefined) {
      await client.query(init);
    }
    return await fn(client);
  } finally {
    await client.end();
  }
}

export function withAdmin<T>(fn: (c: pg.Client) => Promise<T>): Promise<T> {
  return withClient(ADMIN_URL, fn);
}

export function withAgent<T>(role: AgentRole, fn: (c: pg.Client) => Promise<T>): Promise<T> {
  return withClient(agentUrl(role), fn);
}

export function withAgentWritable<T>(role: AgentRole, fn: (c: pg.Client) => Promise<T>): Promise<T> {
  return withClient(agentUrl(role), fn, 'SET default_transaction_read_only = off');
}

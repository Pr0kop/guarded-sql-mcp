import pg from 'pg';
import { generateDataset, DEFAULT_SEED } from '../seed/generate.js';
import { TENANTS } from '../seed/tenants.js';
import { insertDataset } from './load.js';
import { ensureRolesSql } from './roles.js';
import { readSqlFiles } from './sql-files.js';

export interface SetupOptions {
  adminUrl: string;
  agentPassword: string;
  maskingKey: Buffer;
  seed?: number;
}

export interface SetupSummary {
  tenants: number;
  members: number;
  payments: number;
  events: number;
  registrations: number;
}

const CORE_TABLES = [
  'tenants', 'tenant_roles', 'masking_keys', 'members', 'membership_fees', 'payments', 'events', 'event_registrations',
] as const;

export async function setupDatabase(options: SetupOptions): Promise<SetupSummary> {
  const dataset = generateDataset(options.seed ?? DEFAULT_SEED);
  let client: pg.Client;
  try {
    // A malformed URL already throws in the constructor.
    client = new pg.Client({ connectionString: options.adminUrl });
    await client.connect();
  } catch (error) {
    throw new Error(`Cannot connect to the admin database: ${reason(error)}`, { cause: error });
  }
  try {
    try {
      await client.query('BEGIN');
      for (const statement of ensureRolesSql(options.agentPassword)) {
        await client.query(statement);
      }
      await client.query('DROP SCHEMA IF EXISTS agent_api CASCADE');
      await client.query('DROP SCHEMA IF EXISTS core CASCADE');
      for (const file of readSqlFiles()) {
        await client.query(file.sql);
      }
      await insertDataset(client, dataset);
      for (const tenant of TENANTS) {
        await client.query('INSERT INTO core.tenant_roles (role_name, tenant_id) VALUES ($1, $2)', [tenant.role, tenant.id]);
      }
      await client.query('INSERT INTO core.masking_keys (name, key) VALUES ($1, $2)', ['email', options.maskingKey]);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw new Error(`Setup failed: ${reason(error)}`, { cause: error });
    }
    try {
      for (const table of CORE_TABLES) {
        await client.query(`ANALYZE core.${table}`);
      }
    } catch (error) {
      throw new Error(`Setup failed: ${reason(error)}`, { cause: error });
    }
  } finally {
    await client.end().catch(() => undefined);
  }
  return {
    tenants: dataset.tenants.length,
    members: dataset.members.length,
    payments: dataset.payments.length,
    events: dataset.events.length,
    registrations: dataset.registrations.length,
  };
}

function reason(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

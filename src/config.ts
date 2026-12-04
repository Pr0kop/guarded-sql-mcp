import { homedir } from 'node:os';
import { join } from 'node:path';

export class ConfigError extends Error {}

export interface ServerConfig {
  databaseUrl: string;
  auditLogPath: string;
}

export interface SetupConfig {
  adminUrl: string;
  agentPassword: string;
  maskingKey: Buffer | null;
}

export const DEFAULT_ADMIN_URL = 'postgres://gsql_admin:admin-local-only@localhost:55432/guarded_sql';
export const DEFAULT_AGENT_PASSWORD = 'agent-local-only';

const POSTGRES_URL = /^postgres(?:ql)?:\/\//;
const MASKING_KEY_HEX = /^[0-9a-fA-F]{64}$/;

export function loadServerConfig(env: NodeJS.ProcessEnv, homeDir: string = homedir()): ServerConfig {
  const databaseUrl = env.GSQL_DATABASE_URL;
  if (databaseUrl === undefined || databaseUrl === '') {
    throw new ConfigError('GSQL_DATABASE_URL is not set');
  }
  if (!POSTGRES_URL.test(databaseUrl)) {
    throw new ConfigError('GSQL_DATABASE_URL must be a postgres:// or postgresql:// URL');
  }
  const auditLog = env.GSQL_AUDIT_LOG;
  let auditLogPath: string;
  if (auditLog === undefined || auditLog === '') {
    auditLogPath = join(homeDir, '.guarded-sql', 'audit.jsonl');
  } else if (auditLog === '~' || auditLog.startsWith('~/')) {
    auditLogPath = join(homeDir, auditLog.slice(1));
  } else {
    auditLogPath = auditLog;
  }
  return { databaseUrl, auditLogPath };
}

export function loadSetupConfig(env: NodeJS.ProcessEnv): SetupConfig {
  const keyHex = env.GSQL_MASKING_KEY_HEX;
  let maskingKey: Buffer | null = null;
  if (keyHex !== undefined && keyHex !== '') {
    if (!MASKING_KEY_HEX.test(keyHex)) {
      throw new ConfigError('GSQL_MASKING_KEY_HEX must be exactly 64 hex characters');
    }
    maskingKey = Buffer.from(keyHex, 'hex');
  }
  return {
    adminUrl: nonEmpty(env.GSQL_ADMIN_URL) ?? DEFAULT_ADMIN_URL,
    agentPassword: nonEmpty(env.GSQL_AGENT_PASSWORD) ?? DEFAULT_AGENT_PASSWORD,
    maskingKey,
  };
}

function nonEmpty(value: string | undefined): string | undefined {
  return value === undefined || value === '' ? undefined : value;
}

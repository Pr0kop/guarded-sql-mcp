import pg from 'pg';
import { TENANTS } from '../seed/tenants.js';

const ROLE_NAME = /^agent_[0-9a-f]{4}$/;

export function ensureRolesSql(agentPassword: string): string[] {
  const statements: string[] = [
    `DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'gsql_core_owner') THEN CREATE ROLE gsql_core_owner NOLOGIN; END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'gsql_api_owner') THEN CREATE ROLE gsql_api_owner NOLOGIN; END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'gsql_agent') THEN CREATE ROLE gsql_agent NOLOGIN; END IF;
END $$`,
  ];
  const password = pg.Client.prototype.escapeLiteral.call(null, agentPassword) as string;
  for (const { role } of TENANTS) {
    if (!ROLE_NAME.test(role)) {
      throw new Error(`Invalid agent role name: ${role}`);
    }
    statements.push(
      `DO $$ BEGIN IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = '${role}') THEN CREATE ROLE ${role} LOGIN; END IF; END $$`,
      `ALTER ROLE ${role} WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS INHERIT CONNECTION LIMIT 10 PASSWORD ${password}`,
      `GRANT gsql_agent TO ${role} WITH INHERIT TRUE, SET FALSE`,
      `ALTER ROLE ${role} RESET ALL`,
      `DO $$ BEGIN EXECUTE format('ALTER ROLE %I IN DATABASE %I RESET ALL', '${role}', current_database()); END $$`,
      `ALTER ROLE ${role} SET default_transaction_read_only = on`,
      `ALTER ROLE ${role} SET statement_timeout = '5s'`,
      `ALTER ROLE ${role} SET idle_in_transaction_session_timeout = '10s'`,
      `ALTER ROLE ${role} SET search_path = agent_api`,
      `ALTER ROLE ${role} SET temp_file_limit = '256MB'`,
    );
  }
  return statements;
}

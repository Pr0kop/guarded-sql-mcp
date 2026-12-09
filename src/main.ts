import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { JsonlAuditLog } from './audit/audit-log.js';
import { ConfigError, type ServerConfig, loadServerConfig } from './config.js';
import { PgExecutor } from './exec/pg-executor.js';
import { createServer } from './server.js';
import { initParser } from './sql/parser.js';

// The client may close stderr, and an unhandled 'error' from a failed write would end the process.
process.stderr.on('error', () => undefined);

async function main(): Promise<void> {
  await initParser();
  let config: ServerConfig;
  try {
    config = loadServerConfig(process.env);
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
    return;
  }
  const server = createServer({
    executor: new PgExecutor({ connectionString: config.databaseUrl }),
    audit: new JsonlAuditLog(config.auditLogPath),
  });
  await server.connect(new StdioServerTransport());
}

await main();

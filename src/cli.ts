import { randomBytes } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { loadSetupConfig } from './config.js';
import { setupDatabase } from './db/setup.js';

export async function main(argv: string[], env: NodeJS.ProcessEnv = process.env): Promise<number> {
  if (argv[0] !== 'setup' || argv.length !== 1) {
    process.stderr.write('Usage: guarded-sql setup\n');
    return 2;
  }
  const config = loadSetupConfig(env);
  const summary = await setupDatabase({
    adminUrl: config.adminUrl,
    agentPassword: config.agentPassword,
    maskingKey: config.maskingKey ?? randomBytes(32),
  });
  process.stdout.write(
    `Seeded ${summary.tenants} tenants: ${summary.members} members, ${summary.payments} payments, ${summary.events} events, ${summary.registrations} registrations.\n`,
  );
  return 0;
}

const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) {
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (error: unknown) => {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      process.exitCode = 1;
    },
  );
}

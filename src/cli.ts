import { randomBytes } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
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

/** True when node was started with this file, also through a symlinked path or without `.js`. */
function isEntryPoint(): boolean {
  const entry = process.argv[1];
  if (entry === undefined) return false;
  // node runs `node dist/cli` as dist/cli.js but keeps the path as typed in process.argv.
  return [entry, `${entry}.js`].some((candidate) => {
    try {
      // Both sides resolved: --preserve-symlinks-main keeps the symlinked path in import.meta.url.
      return realpathSync(candidate) === realpathSync(fileURLToPath(import.meta.url));
    } catch {
      return false;
    }
  });
}

if (isEntryPoint()) {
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

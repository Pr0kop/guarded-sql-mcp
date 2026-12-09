import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const DIST = fileURLToPath(new URL('../../dist', import.meta.url));

// Without arguments, or with an unknown command, the CLI prints its usage and exits 2 before it
// touches the database.
function runCli(
  cliPath: string,
  nodeArgs: string[] = [],
  args: string[] = [],
): { status: number | null; stdout: string; stderr: string } {
  const run = spawnSync(process.execPath, [...nodeArgs, cliPath, ...args], {
    encoding: 'utf8',
    env: { PATH: process.env.PATH ?? '' },
  });
  return { status: run.status, stdout: run.stdout, stderr: run.stderr };
}

it('runs the bundled setup CLI when started through its real path or a symlinked path', () => {
  const usage = { status: 2, stdout: '', stderr: 'Usage: guarded-sql setup\n' };
  expect(runCli(join(DIST, 'cli.js'))).toStrictEqual(usage);

  const dir = mkdtempSync(join(tmpdir(), 'guarded-sql-cli-'));
  const link = join(dir, 'dist');
  try {
    symlinkSync(DIST, link, 'dir');
    expect(runCli(join(link, 'cli.js'))).toStrictEqual(usage);
    // With this flag node keeps the symlinked path as the module URL instead of resolving it.
    expect(runCli(join(link, 'cli.js'), ['--preserve-symlinks-main'])).toStrictEqual(usage);
  } finally {
    // Remove the link itself first, so the cleanup can never reach the real dist/.
    rmSync(link, { force: true });
    rmSync(dir, { recursive: true, force: true });
  }
});

it('runs the bundled setup CLI when started without the .js extension, and prints usage for unknown commands', () => {
  const usage = { status: 2, stdout: '', stderr: 'Usage: guarded-sql setup\n' };
  // node resolves dist/cli to dist/cli.js but keeps the path as typed in process.argv.
  expect(runCli(join(DIST, 'cli'))).toStrictEqual(usage);
  expect(runCli(join(DIST, 'cli'), [], ['bogus'])).toStrictEqual(usage);
  expect(runCli(join(DIST, 'cli.js'), [], ['bogus'])).toStrictEqual(usage);
  expect(runCli(join(DIST, 'cli.js'), [], ['setup', 'extra'])).toStrictEqual(usage);
});

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export function findProjectDir(relative: string): string {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let level = 0; level <= 4; level++) {
    if (existsSync(join(dir, relative))) {
      return dir;
    }
    const parent = dirname(dir);
    if (parent === dir) {
      break;
    }
    dir = parent;
  }
  throw new Error(`Cannot locate ${relative} near the installed package`);
}

export function readSqlFiles(): { name: string; sql: string }[] {
  const sqlDir = join(findProjectDir(join('db', 'sql')), 'db', 'sql');
  return readdirSync(sqlDir)
    .filter((name) => name.endsWith('.sql'))
    .sort()
    .map((name) => ({ name, sql: readFileSync(join(sqlDir, name), 'utf8') }));
}

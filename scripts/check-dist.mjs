import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { NOTICES_FILE, build } from './build.mjs';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const FILES = ['server.js', 'cli.js', 'libpg-query.wasm', NOTICES_FILE];
const dist = join(root, 'dist');
const fresh = join(root, '.cache', 'dist-check');

await build(fresh);

const stale = FILES.filter((file) => {
  const committed = join(dist, file);
  return !existsSync(committed) || !readFileSync(committed).equals(readFileSync(join(fresh, file)));
});
// Anything else in dist/ would be shipped with the plugin without being built.
const extra = (existsSync(dist) ? readdirSync(dist) : []).filter((file) => !FILES.includes(file)).sort();

if (stale.length > 0 || extra.length > 0) {
  const lines = [...stale.map((file) => `  ${file}`), ...extra.map((file) => `  ${file} (not produced by the build: remove it)`)];
  process.stderr.write(`dist/ is stale: run npm run build\n${lines.join('\n')}\n`);
  process.exit(1);
}

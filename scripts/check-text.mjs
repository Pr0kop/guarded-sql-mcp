import { readdirSync, readFileSync } from 'node:fs';
import { extname, join } from 'node:path';

const SKIP = new Set(['node_modules', 'dist', 'coverage', '.cache', 'package-lock.json']);
const EXTENSIONS = new Set(['.ts', '.mts', '.cts', '.js', '.mjs', '.cjs', '.json', '.md', '.yaml', '.yml', '.sql', '.txt']);
// Files without an extension that the project writes.
const NAMES = new Set(['.gitignore', '.gitattributes', 'LICENSE']);
const EM_DASH = String.fromCodePoint(0x2014);
const root = process.cwd();
let failed = false;

function walk(dir, top) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.has(entry.name)) continue;
    if (top && entry.isDirectory() && entry.name.startsWith('_')) continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(path, false);
    } else if (entry.isFile() && (EXTENSIONS.has(extname(entry.name)) || NAMES.has(entry.name))) {
      const lines = readFileSync(path, 'utf8').split('\n');
      lines.forEach((line, index) => {
        if (line.includes(EM_DASH)) {
          process.stdout.write(`${path.slice(root.length + 1)}:${index + 1}\n`);
          failed = true;
        }
      });
    }
  }
}

walk(root, true);
process.exit(failed ? 1 : 0);

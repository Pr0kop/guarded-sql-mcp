import { readdirSync, readFileSync } from 'node:fs';
import { dirname, extname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

// Generated or installed, skipped only at the top of the project.
const SKIP = new Set(['node_modules', 'dist', 'coverage', '.cache', 'package-lock.json']);
const EXTENSIONS = new Set(['.ts', '.mts', '.cts', '.js', '.mjs', '.cjs', '.json', '.md', '.yaml', '.yml', '.sql', '.txt']);
// Files without an extension that the project writes.
const NAMES = new Set(['.gitignore', '.gitattributes', 'LICENSE']);
const EM_DASH = String.fromCodePoint(0x2014);
// The project this script belongs to, whatever the working directory.
const root = dirname(dirname(fileURLToPath(import.meta.url)));
let failed = false;

function walk(dir, top) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (top && SKIP.has(entry.name)) continue;
    if (top && entry.isDirectory() && entry.name.startsWith('_')) continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(path, false);
    } else if (entry.isFile() && (EXTENSIONS.has(extname(entry.name)) || NAMES.has(entry.name))) {
      const lines = readFileSync(path, 'utf8').split('\n');
      lines.forEach((line, index) => {
        if (line.includes(EM_DASH)) {
          process.stdout.write(`${relative(root, path)}:${index + 1}\n`);
          failed = true;
        }
      });
    }
  }
}

walk(root, true);
process.exit(failed ? 1 : 0);

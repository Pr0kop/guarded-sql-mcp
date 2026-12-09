import { readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const root = dirname(dirname(fileURLToPath(import.meta.url)));

// Bundled CommonJS (pg, the parser's loader) expects require, __filename and __dirname.
const BANNER =
  "import { createRequire as __cr } from 'node:module'; import { fileURLToPath as __fu } from 'node:url'; import { dirname as __dn } from 'node:path'; const require = __cr(import.meta.url); const __filename = __fu(import.meta.url); const __dirname = __dn(__filename);";

export const NOTICES_FILE = 'THIRD_PARTY_NOTICES.txt';
const WASM_FILE = 'libpg-query.wasm';
// Notices of libpg_query, PostgreSQL and the libraries compiled with them, and of the Emscripten runtime.
const WASM_COMPONENTS_NOTICES = join(root, 'scripts', 'third-party', 'libpg-query-wasm.txt');
const RULE = '='.repeat(80);
const THIN_RULE = '-'.repeat(80);
const LICENSE_FILE = /^(licen[cs]e|copying)([.-]|$)/i;
// The package directory of a bundled file: the part up to the last node_modules/<name> or node_modules/@scope/<name>.
const PACKAGE_PATH = /^(.*node_modules\/((?:@[^/]+\/)?[^/]+))\//;
// These packages ship their license only as the last section of their README.
const LICENSE_IN_README = new Set(['pg-types', 'pgpass']);

export function esbuildOptions(outdir) {
  return {
    absWorkingDir: root,
    entryPoints: { server: 'src/main.ts', cli: 'src/cli.ts' },
    outdir,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    minify: false,
    legalComments: 'eof',
    external: ['pg-native', 'cloudflare:sockets'],
    banner: { js: BANNER },
    metafile: true,
    logLevel: 'warning',
  };
}

// Plain code unit order, so the output does not depend on the locale.
function compare(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function normalize(text) {
  return text.replace(/\r\n?/g, '\n').trim();
}

function licenseText(dir, name) {
  const files = readdirSync(dir)
    .filter((file) => LICENSE_FILE.test(file))
    .sort();
  if (files.length > 0) {
    return { source: files.join(', '), text: files.map((file) => normalize(readFileSync(join(dir, file), 'utf8'))).join('\n\n') };
  }
  if (LICENSE_IN_README.has(name)) {
    const lines = readFileSync(join(dir, 'README.md'), 'utf8').replace(/\r\n?/g, '\n').split('\n');
    const start = lines.findIndex((line) => /^#+\s*licen[cs]e\s*$/i.test(line));
    const end = lines.findIndex((line, index) => index > start && line.startsWith('#'));
    const text = start === -1 ? '' : normalize(lines.slice(start + 1, end === -1 ? undefined : end).join('\n'));
    if (text !== '') return { source: 'README.md (license section)', text };
  }
  throw new Error(`${name} ships no license file; add its notice before bundling it`);
}

/** The notices for every package the bundles contain, sorted by name, with the license text each package ships. */
export function thirdPartyNotices(metafile, baseDir = root) {
  const packages = new Map();
  for (const input of Object.keys(metafile.inputs)) {
    const match = PACKAGE_PATH.exec(input);
    if (match) packages.set(match[1], match[2]);
  }
  const entries = [...packages]
    .map(([path, name]) => {
      const dir = join(baseDir, path);
      const { version, license } = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
      if (typeof license !== 'string' || license === '') throw new Error(`${name} declares no license`);
      let { source, text } = licenseText(dir, name);
      const extra = [];
      if (name === 'libpg-query') {
        // The package's LICENSE covers only its own code, not what is compiled into the WASM or its glue.
        source += ', then the components of the WASM and of its JavaScript glue';
        text += `\n\n${normalize(readFileSync(WASM_COMPONENTS_NOTICES, 'utf8'))}`;
        extra.push(`Also covers: ${WASM_FILE}`);
      }
      const fields = [`License: ${license}`, `Text from: ${source}`, ...extra];
      return { name, version, block: [RULE, `${name} ${version}`, ...fields, THIN_RULE, text, ''].join('\n') };
    })
    .sort((a, b) => compare(a.name, b.name) || compare(a.version, b.version));
  const preamble = [
    'Third-party notices',
    '',
    'server.js and cli.js bundle the packages listed below, and libpg-query.wasm is',
    'copied unchanged from the libpg-query package. Each entry gives the package',
    'name and version, its license and the license text that the package ships;',
    'the libpg-query entry also carries the notices of the components compiled',
    'into libpg-query.wasm and into its JavaScript glue, which server.js bundles.',
    '',
  ].join('\n');
  return [preamble, ...entries.map((entry) => entry.block)].join('\n');
}

/** Bundles the stdio server and the setup CLI into outdir (relative paths resolve from the project root). */
export async function build(outdir) {
  const target = resolve(root, outdir);
  const { metafile } = await esbuild.build(esbuildOptions(target));
  // Written rather than copied, so the file does not inherit the package's mode bits.
  writeFileSync(join(target, WASM_FILE), readFileSync(join(root, 'node_modules', 'libpg-query', 'wasm', WASM_FILE)));
  writeFileSync(join(target, NOTICES_FILE), thirdPartyNotices(metafile));
}

/** True when node was started with this file, also through a symlinked path. */
function isEntryPoint() {
  const entry = process.argv[1];
  if (entry === undefined) return false;
  try {
    // Both sides resolved: --preserve-symlinks-main keeps the symlinked path in import.meta.url.
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isEntryPoint()) {
  await build('dist');
}

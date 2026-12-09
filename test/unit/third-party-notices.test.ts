import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as esbuild from 'esbuild';
import { expect, it } from 'vitest';
import { NOTICES_FILE, esbuildOptions, thirdPartyNotices } from '../../scripts/build.mjs';

const RULE = '='.repeat(80);
const THIN_RULE = '-'.repeat(80);
const PACKAGE_PATH = /^.*node_modules\/((?:@[^/]+\/)?[^/]+)\//;

interface NoticeEntry {
  heading: string;
  fields: string[];
  text: string;
}

function readNotices(): NoticeEntry[] {
  const notices = readFileSync(new URL(`../../dist/${NOTICES_FILE}`, import.meta.url), 'utf8');
  return notices
    .split(`\n${RULE}\n`)
    .slice(1)
    .map((block) => {
      const [head = '', text = ''] = block.split(`\n${THIN_RULE}\n`);
      const [heading = '', ...fields] = head.split('\n');
      return { heading, fields, text: text.trim() };
    });
}

it('names every bundled package and the parser WASM in the third-party notices', async () => {
  // The same options as the build, without writing anything, to read which packages end up in the bundles.
  const { metafile } = await esbuild.build({ ...esbuildOptions(join(tmpdir(), 'guarded-sql-unused')), write: false });
  const bundled = new Set<string>();
  for (const input of Object.keys(metafile.inputs)) {
    const name = PACKAGE_PATH.exec(input)?.[1];
    if (name !== undefined) bundled.add(name);
  }
  expect(bundled).toContain('libpg-query');

  const entries = readNotices();
  const version = (name: string): string =>
    (JSON.parse(readFileSync(new URL(`../../node_modules/${name}/package.json`, import.meta.url), 'utf8')) as {
      version: string;
    }).version;
  expect(entries.map((entry) => entry.heading)).toEqual([...bundled].sort().map((name) => `${name} ${version(name)}`));
  for (const entry of entries) {
    expect(entry.fields[0], entry.heading).toMatch(/^License: \S+$/);
    expect(entry.text, entry.heading).not.toBe('');
  }
  const parser = entries.find((entry) => entry.heading.startsWith('libpg-query '));
  expect(parser?.fields).toContain('Also covers: libpg-query.wasm');
  // The WASM carries libpg_query and the PostgreSQL parser source, whose notices the package does not ship.
  for (const notice of [
    'Portions Copyright (c) 1996-2026, PostgreSQL Global Development Group',
    'Portions Copyright (c) 1994, The Regents of the University of California',
    '--- libpg_query ---',
    '--- PostgreSQL ---',
    '--- upb ---',
    '--- utf8_range ---',
    '--- xxHash ---',
    '--- Emscripten runtime ---',
    'Copyright (c) 2010-2014 Emscripten authors, see AUTHORS file.',
    '--- musl libc ---',
    'Copyright © 2005-2020 Rich Felker, et al.',
  ]) {
    expect(parser?.text).toContain(notice);
  }
});

it('names the libpg_query commit that the installed libpg-query was built from', () => {
  // A libpg-query update built from another commit may compile in other components: review the notices then.
  const pkg = JSON.parse(readFileSync(new URL('../../node_modules/libpg-query/package.json', import.meta.url), 'utf8')) as {
    'x-publish': { libpgQueryCommit: string };
  };
  const notices = readFileSync(new URL('../../scripts/third-party/libpg-query-wasm.txt', import.meta.url), 'utf8');
  expect(/\bcommit ([0-9a-f]{40})\b/.exec(notices)?.[1]).toBe(pkg['x-publish'].libpgQueryCommit);
});

it('names the Emscripten release that the installed libpg-query was built with', () => {
  // A newer toolchain may ship another runtime or libc notice: review the Emscripten sections then.
  const pkg = JSON.parse(readFileSync(new URL('../../node_modules/libpg-query/package.json', import.meta.url), 'utf8')) as {
    scripts?: Record<string, string>;
  };
  const script = pkg.scripts?.['wasm:make'];
  expect(script, 'libpg-query has no wasm:make script').toBeTypeOf('string');
  const release = /\bemsdk:(\S+)/.exec(script ?? '')?.[1];
  expect(release, 'the wasm:make script names no emscripten/emsdk image').toBeDefined();

  const notices = readFileSync(new URL('../../scripts/third-party/libpg-query-wasm.txt', import.meta.url), 'utf8');
  expect({
    builtWith: /\bbuilt\s+with\s+Emscripten\s+(\S+?),/.exec(notices)?.[1],
    tag: /\btag\s+(\S+)\s+of\s+emscripten-core\/emscripten\b/.exec(notices)?.[1],
    upstreamPaths: [...notices.matchAll(/^Upstream path: emscripten-core\/emscripten @ (\S+):/gm)].map((match) => match[1]),
  }).toStrictEqual({ builtWith: release, tag: release, upstreamPaths: [release, release] });
});

it('refuses to write notices for a bundled package that ships no license text', () => {
  const base = mkdtempSync(join(tmpdir(), 'guarded-sql-notices-'));
  try {
    const dir = join(base, 'node_modules', 'unlicensed');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'unlicensed', version: '1.0.0', license: 'MIT' }));
    writeFileSync(join(dir, 'README.md'), '# unlicensed\n');
    const metafile = { inputs: { 'node_modules/unlicensed/index.js': { bytes: 0, imports: [] } } };
    expect(() => thirdPartyNotices(metafile, base)).toThrow('unlicensed ships no license file');
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

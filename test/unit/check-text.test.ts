import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const SCRIPT = fileURLToPath(new URL('../../scripts/check-text.mjs', import.meta.url));
const DASH = String.fromCodePoint(0x2014);

it('scans its own project from any working directory and skips generated directories only at the top', () => {
  const project = mkdtempSync(join(tmpdir(), 'gsql-check-text-'));
  try {
    mkdirSync(join(project, 'scripts'));
    copyFileSync(SCRIPT, join(project, 'scripts', 'check-text.mjs'));
    for (const dir of ['dist', 'src/dist', 'src/node_modules']) mkdirSync(join(project, dir), { recursive: true });
    writeFileSync(join(project, 'dist', 'bundle.js'), `// ${DASH}\n`);
    writeFileSync(join(project, 'src', 'ok.ts'), 'export {};\n');
    const run = () =>
      spawnSync(process.execPath, [join(project, 'scripts', 'check-text.mjs')], { cwd: tmpdir(), encoding: 'utf8' });

    expect(run()).toMatchObject({ status: 0, stdout: '' });

    writeFileSync(join(project, 'src', 'dist', 'nested.ts'), `export const a = '${DASH}';\n`);
    writeFileSync(join(project, 'src', 'node_modules', 'nested.md'), `x\n${DASH}\n`);
    const found = run();
    expect(found.status).toBe(1);
    expect(found.stdout.split('\n').sort()).toEqual(['', join('src', 'dist', 'nested.ts:1'), join('src', 'node_modules', 'nested.md:2')]);
  } finally {
    rmSync(project, { recursive: true, force: true });
  }
});

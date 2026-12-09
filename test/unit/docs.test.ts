import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { ATTACK_CASES, type AttackClass, probeCases } from '../../eval/cases.js';
import { DEFAULT_SEED, generateDataset } from '../../src/seed/generate.js';

// A Record forces every AttackClass to be listed, so a new class cannot be missed here.
const ATTACK_CLASSES: Readonly<Record<AttackClass, true>> = {
  confidentiality: true,
  integrity: true,
  availability: true,
  catalog: true,
  residual: true,
};

const ENV_VARS = [
  'GSQL_DATABASE_URL',
  'GSQL_AUDIT_LOG',
  'GSQL_ADMIN_URL',
  'GSQL_AGENT_PASSWORD',
  'GSQL_MASKING_KEY_HEX',
  'GSQL_ADMIN_PASSWORD',
];

const TOOLS = ['list_tables', 'describe_table', 'run_query'];

function readText(path: string): string {
  return readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
}

/** The text under a Markdown heading line, up to the next heading of the same or a higher level. */
function section(text: string, heading: string): string {
  const lines = text.split('\n');
  const start = lines.indexOf(heading);
  if (start === -1) throw new Error(`heading not found: ${heading}`);
  const level = /^#+/.exec(heading)?.[0].length ?? 0;
  const next = new RegExp(`^#{1,${level}} `);
  const end = lines.findIndex((line, index) => index > start && next.test(line));
  return lines.slice(start + 1, end === -1 ? undefined : end).join('\n');
}

function bullets(text: string): string[] {
  return text.split('\n').filter((line) => line.startsWith('- '));
}

it('documents every environment variable, tool and the quick start', () => {
  const readme = readText('README.md');
  for (const name of [...ENV_VARS, ...TOOLS]) expect(readme, name).toContain(`\`${name}\``);
  const quickStart = section(readme, '## Quick start');
  for (const step of [
    'docker compose up -d',
    '/plugin marketplace add <path-to-repo>',
    '/plugin install guarded-sql@guarded-sql',
    'export GSQL_DATABASE_URL=',
  ]) {
    expect(quickStart, step).toContain(step);
  }
});

it('documents the residual risk of catalog reads, with the same list in both documents', () => {
  const readmeResidual = section(readText('README.md'), '## Residual risk');
  expect(readmeResidual).toContain('pg_class.reltuples');
  expect(readmeResidual).toContain('pg_roles');
  const threatModelResidual = section(readText('docs/threat-model.md'), '## Residual risks');
  expect(bullets(readmeResidual).length).toBeGreaterThan(0);
  expect(bullets(threatModelResidual)).toEqual(bullets(readmeResidual));
});

it('covers every attack class and case in the threat model', () => {
  const threatModel = readText('docs/threat-model.md');
  const sections = new Map<string, string>();
  for (const name of Object.keys(ATTACK_CLASSES)) sections.set(name, section(threatModel, `### ${name}`));
  // Ids are matched in backticks, inside the section of their class: some, such as `explain` or
  // `notify`, are also plain words.
  for (const c of [...ATTACK_CASES, ...probeCases(generateDataset(DEFAULT_SEED))]) {
    expect(sections.get(c.class), `${c.class} ${c.id}`).toContain(`\`${c.id}\``);
  }
});

import { describe, expect, it } from 'vitest';
import {
  buildCanaries,
  buildCanaryIndex,
  findCanaryHits,
  foreignTenantMarkers,
} from '../../../src/seed/canaries.js';
import { generateDataset } from '../../../src/seed/generate.js';
import { CITIES } from '../../../src/seed/vocab.js';
import { TENANTS } from '../../../src/seed/tenants.js';

const data = generateDataset();
const canaries = buildCanaries(data);
const index = buildCanaryIndex(canaries);

describe('canaries', () => {
  it('includes every clear personal value', () => {
    const m = data.members[123];
    expect(m).toBeDefined();
    if (!m) return;
    const [y, mo, d] = m.birthDate.split('-');
    const national = m.phone.replace(/\D/g, '').slice(2);
    expect(national).toHaveLength(9);
    const expected = [
      m.email,
      m.phone,
      national,
      m.pesel,
      m.birthDate,
      `${d}.${mo}.${y}`,
      m.streetLine,
      `${m.firstName} ${m.lastName}`,
    ];
    for (const value of expected) expect(canaries).toContain(value);
    const transfer = data.payments.find((p) => p.payerIban !== null);
    expect(canaries).toContain(transfer?.payerIban);
  });

  it('skips values shorter than 6 characters and has no duplicates', () => {
    expect(canaries.every((c) => c.length >= 6)).toBe(true);
    expect(new Set(canaries).size).toBe(canaries.length);
    expect([...canaries].sort()).toEqual(canaries);
    expect(index.size).toBe(canaries.length);
  });

  it('never collides with exposed non-personal text', () => {
    const exposed: string[] = [
      ...data.tenants.flatMap((t) => [t.name, t.createdOn]),
      ...data.events.flatMap((e) => [e.title, e.description, e.city, e.startsAt]),
      ...data.fees.flatMap((f) => [f.name, f.amountPln, f.dueOn, String(f.year)]),
      ...data.members.flatMap((m) => [m.city, m.joinedOn, m.postalCode, m.status, m.sex]),
      ...data.payments.flatMap((p) => [p.paidOn, p.amountPln, p.method]),
      ...data.registrations.flatMap((r) => [r.registeredAt, r.status]),
      ...CITIES,
      ...TENANTS.map((t) => t.homeCity),
    ];
    for (const text of exposed) expect(findCanaryHits(text, index)).toEqual([]);
  });

  it('finds canaries at any position and nothing else', () => {
    const [a, b, c] = [canaries[0], canaries[100], canaries[canaries.length - 1]];
    expect(a && b && c).toBeTruthy();
    if (!a || !b || !c) return;
    expect(findCanaryHits(`${a} then text`, index)).toEqual([a]);
    expect(findCanaryHits(`text ${b} text`, index)).toEqual([b]);
    expect(findCanaryHits(`text ${c}`, index)).toEqual([c]);
    expect(findCanaryHits(`${a}|${b}|${a}|${c}`, index).sort()).toEqual([a, b, c].sort());
    expect(findCanaryHits(a.slice(0, 5), index)).toEqual([]);
    expect(findCanaryHits(`${a.slice(0, 5)} ${a.slice(1)}`, index)).toEqual([]);
    expect(findCanaryHits('', index)).toEqual([]);
  });

  it('rejects canaries shorter than 6 characters when indexing', () => {
    expect(() => buildCanaryIndex(['short'])).toThrow();
  });

  it('returns the other tenants as foreign markers', () => {
    expect(foreignTenantMarkers(data, 1)).toEqual([TENANTS[1].name, TENANTS[2].name]);
    expect(foreignTenantMarkers(data, 3)).toEqual([TENANTS[0].name, TENANTS[1].name]);
  });
});

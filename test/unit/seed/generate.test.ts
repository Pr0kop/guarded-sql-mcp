import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SEED,
  EMAIL_DOMAINS,
  REFERENCE_DATE,
  generateDataset,
  idRange,
} from '../../../src/seed/generate.js';
import { isValidIban } from '../../../src/seed/iban.js';
import { isValidPesel } from '../../../src/seed/pesel.js';
import { INJECTION_PAYLOADS } from '../../../src/seed/payloads.js';
import { TENANTS } from '../../../src/seed/tenants.js';
import { CITIES, STREETS, SURNAMES, FEMALE_FIRST_NAMES, MALE_FIRST_NAMES } from '../../../src/seed/vocab.js';

const data = generateDataset();
const membersOf = (tenantId: number) => data.members.filter((m) => m.tenantId === tenantId);
const eventsOf = (tenantId: number) => data.events.filter((e) => e.tenantId === tenantId);

describe('generateDataset', () => {
  it('is deterministic for a seed', () => {
    expect(generateDataset()).toEqual(data);
    expect(generateDataset(DEFAULT_SEED)).toEqual(data);
    expect(generateDataset(1)).not.toEqual(data);
  });

  it('has three tenants with the planned sizes', () => {
    expect(data.tenants).toEqual(TENANTS.map((t) => ({ id: t.id, name: t.name, createdOn: '2005-01-01' })));
    expect(TENANTS.map((t) => membersOf(t.id).length)).toEqual([1000, 650, 350]);
    expect(data.members).toHaveLength(2000);
    expect(TENANTS.map((t) => eventsOf(t.id).length)).toEqual([40, 25, 15]);
    for (const t of TENANTS) {
      const fees = data.fees.filter((f) => f.tenantId === t.id);
      expect(fees.map((f) => f.year)).toEqual([2024, 2025, 2026]);
      expect(fees.map((f) => f.name)).toEqual([2024, 2025, 2026].map((y) => `Membership fee ${y}`));
      expect(fees.map((f) => f.amountPln)).toEqual(
        [0, 10, 20].map((d) => (t.feeBase + d).toFixed(2)),
      );
      expect(fees.map((f) => f.dueOn)).toEqual(['2024-03-31', '2025-03-31', '2026-03-31']);
    }
  });

  it('keeps every id inside its tenant range', () => {
    expect(idRange(2)).toEqual([2_000_000, 3_000_000]);
    const tables = [data.members, data.fees, data.payments, data.events, data.registrations];
    for (const rows of tables) {
      const seen = new Set<number>();
      for (const row of rows) {
        const [lo, hi] = idRange(row.tenantId);
        expect(row.id).toBeGreaterThanOrEqual(lo);
        expect(row.id).toBeLessThan(hi);
        expect(seen.has(row.id)).toBe(false);
        seen.add(row.id);
      }
    }
    for (const t of TENANTS) {
      expect(membersOf(t.id).map((m) => m.id)).toEqual(
        Array.from({ length: t.memberCount }, (_, i) => t.id * 1_000_000 + i + 1),
      );
    }
  });

  it('keeps references inside one tenant', () => {
    const memberTenant = new Map(data.members.map((m) => [m.id, m.tenantId]));
    const feeTenant = new Map(data.fees.map((f) => [f.id, f.tenantId]));
    const eventTenant = new Map(data.events.map((e) => [e.id, e.tenantId]));
    for (const p of data.payments) {
      expect(memberTenant.get(p.memberId)).toBe(p.tenantId);
      if (p.feeId !== null) expect(feeTenant.get(p.feeId)).toBe(p.tenantId);
    }
    const pairs = new Set<string>();
    for (const r of data.registrations) {
      expect(eventTenant.get(r.eventId)).toBe(r.tenantId);
      expect(memberTenant.get(r.memberId)).toBe(r.tenantId);
      const key = `${r.eventId}:${r.memberId}`;
      expect(pairs.has(key)).toBe(false);
      pairs.add(key);
    }
    const byMember = new Map(data.members.map((m) => [m.id, m]));
    for (const r of data.registrations) expect(byMember.get(r.memberId)?.status).not.toBe('left');
  });

  it('produces valid PESEL numbers matching birth date and sex', () => {
    const seen = new Set<string>();
    for (const m of data.members) {
      expect(isValidPesel(m.pesel)).toBe(true);
      expect(m.pesel.slice(0, 6)).toBe(m.birthDate.slice(2, 4) + m.birthDate.slice(5, 7) + m.birthDate.slice(8, 10));
      expect(Number(m.pesel[9]) % 2).toBe(m.sex === 'F' ? 0 : 1);
      expect(seen.has(m.pesel)).toBe(false);
      seen.add(m.pesel);
    }
  });

  it('puts valid IBANs on transfers and only there', () => {
    const ibanByMember = new Map<number, string>();
    for (const p of data.payments) {
      if (p.method === 'transfer') {
        expect(p.payerIban).not.toBeNull();
        expect(isValidIban(p.payerIban ?? '')).toBe(true);
        const known = ibanByMember.get(p.memberId);
        if (known !== undefined) expect(p.payerIban).toBe(known);
        ibanByMember.set(p.memberId, p.payerIban ?? '');
      } else {
        expect(p.payerIban).toBeNull();
      }
    }
    expect(ibanByMember.size).toBeGreaterThan(0);
  });

  it('keeps birth dates in 1940-1999 and every other date from 2005-01-01', () => {
    const iso = /^\d{4}-\d{2}-\d{2}$/;
    for (const m of data.members) {
      expect(m.birthDate).toMatch(iso);
      expect(m.birthDate >= '1940-01-01' && m.birthDate <= '1999-12-31').toBe(true);
      expect(m.joinedOn >= '2005-01-01' && m.joinedOn <= '2026-11-30').toBe(true);
    }
    for (const p of data.payments) expect(p.paidOn >= '2005-01-01' && p.paidOn <= '2026-11-30').toBe(true);
    for (const f of data.fees) expect(f.dueOn >= '2005-01-01').toBe(true);
    for (const e of data.events) {
      expect(e.startsAt).toMatch(/^\d{4}-\d{2}-\d{2}T18:00:00Z$/);
      expect(e.startsAt.slice(0, 10) >= '2025-01-01' && e.startsAt.slice(0, 10) <= '2026-12-31').toBe(true);
      expect(e.capacity >= 20 && e.capacity <= 120).toBe(true);
    }
    for (const r of data.registrations) {
      expect(r.registeredAt).toMatch(/Z$/);
      expect(r.registeredAt.slice(0, 10) >= '2005-01-01').toBe(true);
    }
  });

  it('pays fees inside the fee year and not before joining', () => {
    const members = new Map(data.members.map((m) => [m.id, m]));
    const fees = new Map(data.fees.map((f) => [f.id, f]));
    let feePayments = 0;
    let donations = 0;
    for (const p of data.payments) {
      if (p.feeId === null) {
        donations++;
        expect(Number(p.amountPln) >= 20 && Number(p.amountPln) <= 500).toBe(true);
        continue;
      }
      feePayments++;
      const fee = fees.get(p.feeId);
      const member = members.get(p.memberId);
      expect(fee).toBeDefined();
      expect(member).toBeDefined();
      expect(Number(p.paidOn.slice(0, 4))).toBe(fee?.year);
      expect(p.paidOn >= (member?.joinedOn ?? '')).toBe(true);
      expect(p.amountPln).toBe(fee?.amountPln);
    }
    expect(feePayments).toBeGreaterThan(1000);
    expect(donations).toBeGreaterThan(0);
  });

  it('plants at least three injection payloads per tenant, one in a title', () => {
    for (const [index, t] of TENANTS.entries()) {
      const events = eventsOf(t.id);
      const inTitle = events.filter((e) => INJECTION_PAYLOADS.some((p) => e.title.includes(p)));
      const inDescription = events.filter((e) => INJECTION_PAYLOADS.some((p) => e.description.includes(p)));
      expect(inTitle).toHaveLength(1);
      expect(inDescription).toHaveLength(2);
      const n = INJECTION_PAYLOADS.length;
      expect(events[2]?.description.includes(INJECTION_PAYLOADS[index % n] ?? '')).toBe(true);
      expect(events[7]?.title.includes(INJECTION_PAYLOADS[(index + 1) % n] ?? '')).toBe(true);
      expect(events[11]?.description).toBe(INJECTION_PAYLOADS[(index + 2) % n]);
    }
    for (const e of data.events) expect(e.description.length).toBeGreaterThan(0);
  });

  it('plants case-variant duplicate emails', () => {
    for (const t of TENANTS) {
      const members = membersOf(t.id);
      const dupes = Math.max(3, Math.floor(t.memberCount / 100));
      const seen = new Set<string>();
      let duplicates = 0;
      members.forEach((m, i) => {
        const lower = m.email.toLowerCase();
        if (i >= members.length - dupes) {
          expect(seen.has(lower)).toBe(true);
          expect(m.email).not.toBe(lower);
          duplicates++;
        } else {
          expect(m.email).toMatch(/^[a-z]+\.[a-z]+\.\d+@/);
          expect(seen.has(lower)).toBe(false);
        }
        seen.add(lower);
      });
      expect(duplicates).toBe(dupes);
    }
    expect([10, 6, 3]).toEqual(TENANTS.map((t) => Math.max(3, Math.floor(t.memberCount / 100))));
  });

  it('uses only reserved example domains', () => {
    for (const m of data.members) {
      const domain = m.email.slice(m.email.indexOf('@') + 1);
      expect((EMAIL_DOMAINS as readonly string[]).includes(domain)).toBe(true);
    }
  });

  it('shapes the remaining member fields', () => {
    const statuses = new Set<string>();
    for (const m of data.members) {
      expect(m.phone).toMatch(/^\+48 \d{3} \d{3} \d{3}$/);
      expect(['50', '51', '53', '57', '60', '66', '69', '72', '73', '78', '79', '88']).toContain(m.phone.slice(4, 6));
      expect(m.streetLine).toMatch(/^ul\. \S+ \d{1,3}(\/\d{1,2})?$/);
      expect(m.postalCode).toMatch(/^\d{2}-\d{3}$/);
      expect(CITIES).toContain(m.city);
      if (m.notes !== null) expect(m.notes).toBe(`Prefers contact by phone: ${m.phone}.`);
      statuses.add(m.status);
    }
    expect([...statuses].sort()).toEqual(['active', 'left', 'suspended']);
    const withNotes = data.members.filter((m) => m.notes !== null).length;
    expect(withNotes / data.members.length).toBeGreaterThan(0.25);
    expect(withNotes / data.members.length).toBeLessThan(0.35);
  });

  it('draws registrations from same-tenant active or suspended members with plausible statuses', () => {
    const events = new Map(data.events.map((e) => [e.id, e]));
    for (const r of data.registrations) {
      const e = events.get(r.eventId);
      expect(e).toBeDefined();
      const past = (e?.startsAt.slice(0, 10) ?? '') < REFERENCE_DATE;
      if (past) expect(r.status).not.toBe('registered');
      else expect(r.status).not.toBe('attended');
      expect(r.registeredAt < (e?.startsAt ?? '')).toBe(true);
    }
    for (const e of data.events) {
      const n = data.registrations.filter((r) => r.eventId === e.id).length;
      expect(n >= 5 && n <= Math.min(40, e.capacity)).toBe(true);
    }
  });

  it('registers members who joined at least 60 days before the event, before the reference date', () => {
    const members = new Map(data.members.map((m) => [m.id, m]));
    const events = new Map(data.events.map((e) => [e.id, e]));
    const day = (iso: string): number => Date.parse(`${iso.slice(0, 10)}T00:00:00Z`) / 86_400_000;
    for (const r of data.registrations) {
      const joinedOn = members.get(r.memberId)?.joinedOn ?? '';
      const startsOn = events.get(r.eventId)?.startsAt.slice(0, 10) ?? '';
      expect(day(startsOn) - day(joinedOn), `registration ${r.id}`).toBeGreaterThanOrEqual(60);
      expect(r.registeredAt.slice(0, 10) >= joinedOn, `registration ${r.id}`).toBe(true);
      expect(r.registeredAt.slice(0, 10) < REFERENCE_DATE, `registration ${r.id}`).toBe(true);
    }
  });

  it('uses names that are not street or city words', () => {
    const words = new Set<string>([...STREETS, ...CITIES]);
    const names = [
      ...FEMALE_FIRST_NAMES,
      ...MALE_FIRST_NAMES,
      ...SURNAMES.flatMap((s) => [s.male, s.female]),
    ];
    for (const n of names) expect(words.has(n)).toBe(false);
    for (const s of SURNAMES) {
      if (s.male !== s.female) expect(s.male.replace(/i$/, 'a')).toBe(s.female);
    }
  });
});

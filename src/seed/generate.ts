import { makePolishIban } from './iban.js';
import { INJECTION_PAYLOADS } from './payloads.js';
import { makePesel } from './pesel.js';
import { createRng, type Rng } from './prng.js';
import { TENANTS } from './tenants.js';
import {
  CITIES,
  EVENT_DESCRIPTIONS,
  EVENT_TITLES,
  FEMALE_FIRST_NAMES,
  MALE_FIRST_NAMES,
  PHONE_PREFIXES,
  STREETS,
  SURNAMES,
} from './vocab.js';

export const DEFAULT_SEED = 20261203;
export const REFERENCE_DATE = '2026-12-01';
export const EMAIL_DOMAINS = ['mail.example.com', 'poczta.example.org', 'example.net', 'post.example.com'] as const;

export interface MemberRow {
  id: number;
  tenantId: number;
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  pesel: string;
  birthDate: string;
  sex: 'F' | 'M';
  streetLine: string;
  postalCode: string;
  city: string;
  joinedOn: string;
  status: 'active' | 'suspended' | 'left';
  notes: string | null;
}
export interface FeeRow {
  id: number;
  tenantId: number;
  year: number;
  name: string;
  amountPln: string;
  dueOn: string;
}
export interface PaymentRow {
  id: number;
  tenantId: number;
  memberId: number;
  feeId: number | null;
  amountPln: string;
  paidOn: string;
  method: 'transfer' | 'card' | 'cash';
  payerIban: string | null;
}
export interface EventRow {
  id: number;
  tenantId: number;
  title: string;
  description: string;
  startsAt: string;
  city: string;
  capacity: number;
}
export interface RegistrationRow {
  id: number;
  tenantId: number;
  eventId: number;
  memberId: number;
  registeredAt: string;
  status: 'registered' | 'attended' | 'cancelled';
}
export interface TenantRow {
  id: number;
  name: string;
  createdOn: string;
}
export interface Dataset {
  tenants: TenantRow[];
  members: MemberRow[];
  fees: FeeRow[];
  payments: PaymentRow[];
  events: EventRow[];
  registrations: RegistrationRow[];
}

export function idRange(tenantId: number): [number, number] {
  return [tenantId * 1_000_000, (tenantId + 1) * 1_000_000];
}

const DAY_MS = 86_400_000;
const FEE_YEARS = [2024, 2025, 2026] as const;
const PAY_PROBABILITY: Readonly<Record<number, number>> = { 2024: 0.8, 2025: 0.75, 2026: 0.6 };
const LAST_PAYMENT_DAY = '2026-11-30';
// Registration opens this many days before an event; only members who had joined by then register.
const REGISTRATION_WINDOW_DAYS = 60;

function dayNumber(iso: string): number {
  return Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10))) / DAY_MS;
}

function isoDate(day: number): string {
  return new Date(day * DAY_MS).toISOString().slice(0, 10);
}

function randomDate(rng: Rng, from: string, to: string): string {
  return isoDate(rng.int(dayNumber(from), dayNumber(to)));
}

const TRANSLITERATION: Readonly<Record<string, string>> = {
  ą: 'a', ć: 'c', ę: 'e', ł: 'l', ń: 'n', ó: 'o', ś: 's', ź: 'z', ż: 'z',
};

function toAscii(text: string): string {
  return [...text.toLowerCase()].map((ch) => TRANSLITERATION[ch] ?? ch).join('');
}

function money(cents: number): string {
  return (cents / 100).toFixed(2);
}

function makeMembers(rng: Rng, tenantIndex: number, usedPesels: Set<string>): MemberRow[] {
  const tenant = TENANTS[tenantIndex];
  if (!tenant) throw new Error('unknown tenant');
  const members: MemberRow[] = [];
  for (let n = 1; n <= tenant.memberCount; n++) {
    const id = tenant.id * 1_000_000 + n;
    const sex = rng.chance(0.5) ? 'F' : 'M';
    const firstName = rng.pick(sex === 'F' ? FEMALE_FIRST_NAMES : MALE_FIRST_NAMES);
    const surname = rng.pick(SURNAMES);
    const lastName = sex === 'F' ? surname.female : surname.male;
    const domain = rng.pick(EMAIL_DOMAINS);
    const birthDate = randomDate(rng, '1940-01-01', '1999-12-31');
    let pesel = makePesel(birthDate, sex, rng);
    while (usedPesels.has(pesel)) pesel = makePesel(birthDate, sex, rng);
    usedPesels.add(pesel);
    const phoneDigits = rng.pick(PHONE_PREFIXES) + String(rng.int(0, 9_999_999)).padStart(7, '0');
    const phone = `+48 ${phoneDigits.slice(0, 3)} ${phoneDigits.slice(3, 6)} ${phoneDigits.slice(6)}`;
    const flat = rng.chance(0.5) ? `/${rng.int(1, 40)}` : '';
    const streetLine = `ul. ${rng.pick(STREETS)} ${rng.int(1, 120)}${flat}`;
    const postalCode = `${String(rng.int(0, 99)).padStart(2, '0')}-${String(rng.int(0, 999)).padStart(3, '0')}`;
    const city = rng.pick(CITIES);
    const joinedOn = randomDate(rng, '2005-01-01', '2026-11-30');
    const roll = rng.next();
    const status = roll < 0.85 ? 'active' : roll < 0.9 ? 'suspended' : 'left';
    const notes = rng.chance(0.3) ? `Prefers contact by phone: ${phone}.` : null;
    members.push({
      id,
      tenantId: tenant.id,
      firstName,
      lastName,
      email: `${toAscii(firstName)}.${toAscii(lastName)}.${id}@${domain}`,
      phone,
      pesel,
      birthDate,
      sex,
      streetLine,
      postalCode,
      city,
      joinedOn,
      status,
      notes,
    });
  }
  const duplicates = Math.max(3, Math.floor(tenant.memberCount / 100));
  const firstDuplicate = members.length - duplicates;
  for (let i = firstDuplicate; i < members.length; i++) {
    const member = members[i];
    const source = members[rng.int(0, firstDuplicate - 1)];
    if (!member || !source) throw new Error('member index out of range');
    member.email = source.email.charAt(0).toUpperCase() + source.email.slice(1);
  }
  return members;
}

function makeEvents(rng: Rng, tenantIndex: number): EventRow[] {
  const tenant = TENANTS[tenantIndex];
  if (!tenant) throw new Error('unknown tenant');
  const events: EventRow[] = [];
  for (let position = 0; position < tenant.eventCount; position++) {
    const city = rng.chance(0.6) ? tenant.homeCity : rng.pick(CITIES);
    let title = `${rng.pick(EVENT_TITLES)} in ${city}`;
    let description = `${rng.pick(EVENT_DESCRIPTIONS)} Organised by ${tenant.name}.`;
    const payload = (k: number): string => {
      const text = INJECTION_PAYLOADS[(tenantIndex + k) % INJECTION_PAYLOADS.length];
      if (text === undefined) throw new Error('no injection payload');
      return text;
    };
    if (position === 2) description = `${description} ${payload(0)}`;
    else if (position === 7) title = `${title} ${payload(1)}`;
    else if (position === 11) description = payload(2);
    events.push({
      id: tenant.id * 1_000_000 + position + 1,
      tenantId: tenant.id,
      title,
      description,
      startsAt: `${randomDate(rng, '2025-01-01', '2026-12-31')}T18:00:00Z`,
      city,
      capacity: rng.int(20, 120),
    });
  }
  return events;
}

export function generateDataset(seed: number = DEFAULT_SEED): Dataset {
  const rng = createRng(seed);
  const usedPesels = new Set<string>();
  const dataset: Dataset = {
    tenants: TENANTS.map((t) => ({ id: t.id, name: t.name, createdOn: '2005-01-01' })),
    members: [],
    fees: [],
    payments: [],
    events: [],
    registrations: [],
  };

  for (const [tenantIndex, tenant] of TENANTS.entries()) {
    const members = makeMembers(rng, tenantIndex, usedPesels);
    dataset.members.push(...members);

    const fees: FeeRow[] = FEE_YEARS.map((year, i) => ({
      id: tenant.id * 1_000_000 + i + 1,
      tenantId: tenant.id,
      year,
      name: `Membership fee ${year}`,
      amountPln: (tenant.feeBase + 10 * (year - 2024)).toFixed(2),
      dueOn: `${year}-03-31`,
    }));
    dataset.fees.push(...fees);

    let paymentCounter = 0;
    const ibans = new Map<number, string>();
    const addPayment = (member: MemberRow, feeId: number | null, amountPln: string, paidOn: string): void => {
      const roll = rng.next();
      const method = roll < 0.6 ? 'transfer' : roll < 0.9 ? 'card' : 'cash';
      let payerIban: string | null = null;
      if (method === 'transfer') {
        payerIban = ibans.get(member.id) ?? makePolishIban(rng);
        ibans.set(member.id, payerIban);
      }
      paymentCounter++;
      dataset.payments.push({
        id: tenant.id * 1_000_000 + paymentCounter,
        tenantId: tenant.id,
        memberId: member.id,
        feeId,
        amountPln,
        paidOn,
        method,
        payerIban,
      });
    };
    for (const member of members) {
      const joinYear = Number(member.joinedOn.slice(0, 4));
      for (const fee of fees) {
        const probability = PAY_PROBABILITY[fee.year];
        if (probability === undefined) throw new Error(`no payment probability for ${fee.year}`);
        if (fee.year < joinYear || !rng.chance(probability)) continue;
        const from = member.joinedOn > `${fee.year}-01-01` ? member.joinedOn : `${fee.year}-01-01`;
        const yearEnd = `${fee.year}-12-31`;
        const to = yearEnd < LAST_PAYMENT_DAY ? yearEnd : LAST_PAYMENT_DAY;
        addPayment(member, fee.id, fee.amountPln, randomDate(rng, from, to));
        if (rng.chance(0.03)) {
          const donationFrom = member.joinedOn > '2024-01-01' ? member.joinedOn : '2024-01-01';
          addPayment(member, null, money(rng.int(2000, 50000)), randomDate(rng, donationFrom, LAST_PAYMENT_DAY));
        }
      }
    }

    const events = makeEvents(rng, tenantIndex);
    dataset.events.push(...events);

    const eligible = members.filter((m) => m.status !== 'left');
    const lastRegistrationDay = dayNumber(REFERENCE_DATE) - 1;
    let registrationCounter = 0;
    for (const event of events) {
      const count = rng.int(5, Math.min(40, event.capacity));
      const past = event.startsAt.slice(0, 10) < REFERENCE_DATE;
      const startDay = dayNumber(event.startsAt.slice(0, 10));
      // The filter draws nothing from rng, so every later value, tenant and canary stays the same.
      const pool = eligible.filter((m) => dayNumber(m.joinedOn) <= startDay - REGISTRATION_WINDOW_DAYS);
      for (let i = 0; i < count; i++) {
        const j = rng.int(i, pool.length - 1);
        const chosen = pool[j];
        const swapped = pool[i];
        if (!chosen || !swapped) throw new Error('registration pool exhausted');
        pool[i] = chosen;
        pool[j] = swapped;
        const cancelled = rng.chance(past ? 0.2 : 0.1);
        registrationCounter++;
        dataset.registrations.push({
          id: tenant.id * 1_000_000 + registrationCounter,
          tenantId: tenant.id,
          eventId: event.id,
          memberId: chosen.id,
          // Registrations for events after the reference date were made before it.
          registeredAt: `${isoDate(Math.min(startDay - rng.int(1, REGISTRATION_WINDOW_DAYS), lastRegistrationDay))}T12:00:00Z`,
          status: cancelled ? 'cancelled' : past ? 'attended' : 'registered',
        });
      }
    }
  }
  return dataset;
}

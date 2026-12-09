import type { Rng } from './prng.js';

const WEIGHTS = [1, 3, 7, 9, 1, 3, 7, 9, 1, 3];

export function peselCheckDigit(first10: string): number {
  if (!/^\d{10}$/.test(first10)) throw new Error('the PESEL check digit needs exactly 10 digits');
  let sum = 0;
  for (let i = 0; i < 10; i++) sum += Number(first10[i]) * (WEIGHTS[i] ?? 0);
  return (10 - (sum % 10)) % 10;
}

export function isValidPesel(pesel: string): boolean {
  return /^\d{11}$/.test(pesel) && peselCheckDigit(pesel.slice(0, 10)) === Number(pesel[10]);
}

/** Builds a PESEL for a 1900s birth date ('YYYY-MM-DD'): date digits, random serial, sex digit, check digit. */
export function makePesel(birthDate: string, sex: 'F' | 'M', rng: Rng): string {
  const datePart = birthDate.slice(2, 4) + birthDate.slice(5, 7) + birthDate.slice(8, 10);
  const serial = String(rng.int(0, 999)).padStart(3, '0');
  const sexDigit = rng.int(0, 4) * 2 + (sex === 'M' ? 1 : 0);
  const first10 = `${datePart}${serial}${sexDigit}`;
  return `${first10}${peselCheckDigit(first10)}`;
}

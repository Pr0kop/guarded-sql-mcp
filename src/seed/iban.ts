import type { Rng } from './prng.js';

function mod97(digits: string): number {
  let rest = 0;
  for (const ch of digits) rest = (rest * 10 + Number(ch)) % 97;
  return rest;
}

function toDigits(text: string): string {
  let out = '';
  for (const ch of text) {
    const code = ch.charCodeAt(0);
    out += code >= 65 && code <= 90 ? String(code - 55) : ch;
  }
  return out;
}

/** ISO 13616 mod-97 check. */
export function isValidIban(iban: string): boolean {
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(iban)) return false;
  return mod97(toDigits(iban.slice(4) + iban.slice(0, 4))) === 1;
}

/** 'PL' + 2 check digits + 24 random digits (28 characters in total). */
export function makePolishIban(rng: Rng): string {
  let bban = '';
  for (let i = 0; i < 24; i++) bban += String(rng.int(0, 9));
  // P = 25, L = 21
  const check = 98 - mod97(`${bban}252100`);
  return `PL${String(check).padStart(2, '0')}${bban}`;
}

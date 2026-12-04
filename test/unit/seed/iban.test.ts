import { describe, expect, it } from 'vitest';
import { createRng } from '../../../src/seed/prng.js';
import { isValidIban, makePolishIban } from '../../../src/seed/iban.js';

describe('iban', () => {
  it('validates IBAN checksums', () => {
    expect(isValidIban('PL61109010140000071219812874')).toBe(true);
    expect(isValidIban('PL61109010140000071219812875')).toBe(false);
  });

  it('makes valid Polish IBANs', () => {
    const rng = createRng(11);
    for (let i = 0; i < 1000; i++) {
      const iban = makePolishIban(rng);
      expect(iban).toMatch(/^PL\d{26}$/);
      expect(isValidIban(iban)).toBe(true);
    }
  });
});

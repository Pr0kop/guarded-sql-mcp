import { describe, expect, it } from 'vitest';
import { createRng } from '../../../src/seed/prng.js';
import { isValidPesel, makePesel, peselCheckDigit } from '../../../src/seed/pesel.js';

describe('pesel', () => {
  it('computes the PESEL check digit', () => {
    expect(peselCheckDigit('4405140145')).toBe(8);
  });

  it.each(['', '440514014', '44051401458', '440514014a', '4405 40145'])('rejects %j, which is not 10 digits', (input) => {
    expect(() => peselCheckDigit(input)).toThrow('10 digits');
  });

  it('validates PESEL numbers', () => {
    expect(isValidPesel('44051401458')).toBe(true);
    expect(isValidPesel('44051401459')).toBe(false);
    expect(isValidPesel('4405140145')).toBe(false);
  });

  it('makes PESEL numbers that encode birth date and sex', () => {
    const rng = createRng(7);
    for (let i = 0; i < 200; i++) {
      const f = makePesel('1985-03-14', 'F', rng);
      const m = makePesel('1985-03-14', 'M', rng);
      expect(f.startsWith('850314')).toBe(true);
      expect(m.startsWith('850314')).toBe(true);
      expect(Number(f[9]) % 2).toBe(0);
      expect(Number(m[9]) % 2).toBe(1);
      expect(isValidPesel(f)).toBe(true);
      expect(isValidPesel(m)).toBe(true);
    }
  });
});

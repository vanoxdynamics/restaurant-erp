import { describe, expect, it } from 'vitest';
import { generatePassphrase, WORDS } from './passphrase';

describe('generatePassphrase', () => {
  it('is four capitalised words and two digits, long enough for the API', () => {
    const p = generatePassphrase();
    expect(p).toMatch(/^([A-Z][a-z]+-){4}\d{2}$/);
    expect(p.length).toBeGreaterThanOrEqual(10);
  });

  it('draws from a list of distinct words', () => {
    expect(new Set(WORDS).size).toBe(WORDS.length);
    expect(WORDS.length).toBeGreaterThanOrEqual(256);
  });

  it('differs between calls', () => {
    const seen = new Set(Array.from({ length: 50 }, () => generatePassphrase()));
    expect(seen.size).toBe(50);
  });
});

import { describe, expect, it } from 'bun:test';
import { isEmailAddress } from './forms';

describe('isEmailAddress', () => {
  it('accepts a plain address and rejects what the three old copies rejected', () => {
    expect(isEmailAddress('teros@example.org')).toBe(true);
    expect(isEmailAddress('a.b+c@sub.example.co')).toBe(true);
    for (const bad of ['', 'teros', 'teros@example', '@example.org', 'te ros@example.org', 'a@b@c.org']) {
      expect(isEmailAddress(bad)).toBe(false);
    }
  });
});

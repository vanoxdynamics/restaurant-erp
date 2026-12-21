import { describe, expect, it } from 'vitest';
import { usernameProblem } from './username';

describe('usernameProblem', () => {
  it('accepts what the admin app can sign in with', () => {
    for (const ok of ['cafe.owner', 'cafe_owner', 'owner1', 'abc']) expect(usernameProblem(ok)).toBeNull();
  });

  it('leaves an empty value to required', () => {
    expect(usernameProblem('')).toBeNull();
  });

  it('rejects emails, spaces, hyphens and other symbols with a reason', () => {
    expect(usernameProblem('me@cafe.com')).toMatch(/email/);
    expect(usernameProblem('cafe owner')).toMatch(/spaces/);
    expect(usernameProblem('cafe-owner')).toMatch(/hyphen/i);
    expect(usernameProblem('cafe!#')).toMatch(/! #/);
  });

  it('checks the length', () => {
    expect(usernameProblem('ab')).toMatch(/3/);
    expect(usernameProblem('a'.repeat(51))).toMatch(/50/);
  });
});

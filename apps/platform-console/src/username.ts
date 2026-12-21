/**
 * Staff usernames, the owner's included: what they type to sign in to the admin app.
 * Must match the API's rule in services/api-fastapi/app/schemas/staff.py (Username).
 */
export const USERNAME_RULE = '3–50 characters: lowercase letters, digits, dot (.) or underscore (_). No spaces, @ or -.';

/** Why `value` cannot be a username, or null when it can. An empty value is left to `required`. */
export function usernameProblem(value: string): string | null {
  const v = value.trim();
  if (!v) return null;
  if (v.includes('@')) return 'Not an email address: the owner signs in with a plain username, such as cafe.owner';
  if (/\s/.test(v)) return 'No spaces: use a dot or underscore instead, such as cafe.owner';
  if (v.includes('-')) return 'No hyphens: use a dot or underscore instead, such as cafe_owner';
  const bad = [...new Set(v.toLowerCase().replace(/[a-z0-9._]/g, ''))];
  if (bad.length) return `Not allowed: ${bad.join(' ')}. Use only a–z, 0–9, dot or underscore`;
  if (v.length < 3) return 'At least 3 characters';
  if (v.length > 50) return 'At most 50 characters';
  return null;
}

/**
 * The last cashier's PIN, kept as a slow one-way hash so that they (and nobody else) can unlock this till while it is offline.
 * A short PIN can be guessed by someone who copies the device's storage; that is why only a cashier's is ever kept, never a
 * manager's or owner's, and why an offline sign-in can do nothing but sell.
 */
export interface PinHash {
  salt: string;
  rounds: number;
  hash: string;
}

const ROUNDS = 600_000;
const toText = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const toBytes = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

async function derive(pin: string, salt: Uint8Array<ArrayBuffer>, rounds: number): Promise<string> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(pin), 'PBKDF2', false, ['deriveBits']);
  return toText(new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: rounds }, key, 256)));
}

export async function hashPin(pin: string): Promise<PinHash> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return { salt: toText(salt), rounds: ROUNDS, hash: await derive(pin, salt, ROUNDS) };
}

export const pinMatches = async (pin: string, kept: PinHash) => (await derive(pin, toBytes(kept.salt), kept.rounds)) === kept.hash;

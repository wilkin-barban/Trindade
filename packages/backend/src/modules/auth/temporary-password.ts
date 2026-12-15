import { randomInt } from 'node:crypto';

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';

/** Server-generated one-time credential. The prefix makes it recognisable when read aloud; entropy is in the suffix. */
export function generateTemporaryPassword(): string {
  let suffix = '';
  for (let i = 0; i < 14; i += 1) suffix += ALPHABET[randomInt(ALPHABET.length)];
  return `Trindade-${suffix}`;
}

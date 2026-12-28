import { createHash, randomInt } from 'node:crypto';

const ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const KEY_START = 'rk_live_';
const SECRET_LENGTH = 32;
const VISIBLE_LENGTH = 8;

export const API_KEY_PATTERN = new RegExp(`^${KEY_START}[0-9A-Za-z]{${SECRET_LENGTH}}$`);

/** A fast hash is safe here because the key is random, unlike a password. */
export function hashApiKey(key: string): string {
  return createHash('sha256').update(key).digest('hex');
}

/** Returns the full key, which is shown once, and the parts that are stored. */
export function createApiKey(): { key: string; prefix: string; keyHash: string } {
  const secret = Array.from({ length: SECRET_LENGTH }, () => ALPHABET[randomInt(62)]).join('');
  const key = KEY_START + secret;
  return {
    key,
    prefix: key.slice(0, KEY_START.length + VISIBLE_LENGTH),
    keyHash: hashApiKey(key),
  };
}

import { createHash } from 'node:crypto';

const WORDS =
  'lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod tempor incididunt ut labore et dolore magna aliqua enim ad minim veniam quis nostrud exercitation ullamco laboris nisi aliquip ex ea commodo consequat duis aute irure in reprehenderit voluptate velit esse cillum fugiat nulla pariatur'.split(
    ' ',
  );

const PLACEHOLDER = /⟦[^⟦⟧]*⟧/g;

/** One token per word. Joining the tokens gives the full answer. */
export function tokenize(text: string): string[] {
  return text.match(/\S+\s*/g) ?? [];
}

/**
 * Same prompt, same answer. Placeholders from the prompt are repeated first, as a real
 * model does when it refers back to a masked value.
 */
export function generateTokens(prompt: string, count: number): string[] {
  const words = [...new Set(prompt.match(PLACEHOLDER) ?? [])].slice(0, count);
  let state = createHash('sha256').update(prompt).digest().readUInt32LE(0);
  while (words.length < count) {
    // A linear congruential generator is enough to make answers differ between prompts.
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    words.push(WORDS[(state >>> 16) % WORDS.length] ?? 'lorem');
  }
  return words.map((word, i) => (i === words.length - 1 ? word : `${word} `));
}

/** A deterministic unit vector. It carries no meaning; it only has the right shape. */
export function fakeEmbedding(text: string, dimensions = 384): number[] {
  const values = Array.from({ length: dimensions }, (_, i) => {
    const hash = createHash('sha256').update(`${i}:${text}`).digest();
    return hash.readInt32LE(0) / 2 ** 31;
  });
  const norm = Math.hypot(...values);
  return values.map((value) => value / norm);
}

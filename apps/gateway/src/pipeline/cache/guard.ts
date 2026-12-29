import { haveOpposites, haveSameUnits, haveSwappedDirection } from './word-rules.js';

/**
 * Embeddings place "capital of France" and "capital of Germany" close together. This guard
 * looks at the details that change an answer, and accepts a cached one only if both questions
 * agree on all of them.
 */
export function sameCriticalTokens(a: string, b: string): boolean {
  const left = analyse(a);
  const right = analyse(b);
  return (
    sameSet(left.numbers, right.numbers) &&
    left.negated === right.negated &&
    left.excludes === right.excludes &&
    haveSameUnits(left.words, right.words) &&
    !haveOpposites(left.words, right.words) &&
    !haveSwappedDirection(left.sequence, right.sequence) &&
    covers(right, left) &&
    covers(left, right)
  );
}

interface Analysis {
  /** Lowercase, for comparing whole phrases. */
  text: string;
  words: Set<string>;
  /** The same words in their order. */
  sequence: string[];
  numbers: Set<string>;
  negated: boolean;
  excludes: boolean;
  /** Names and other single words that the other text must contain as well. */
  names: Set<string>;
  /** Quoted strings and code identifiers, compared as a whole. */
  phrases: Set<string>;
}

const NEGATION = /\b(?:not|no|never|without|cannot)\b|n['’]t\b/i;
const EXCLUSION = /\b(?:except|excluding|besides)\b/i;
const NUMBER = /(?<![\p{L}\d_.])\d[\d,]*(?:\.\d+)?/gu;
/** A leading apostrophe does not count, so that contractions are not taken for quotes. */
const QUOTED = /"([^"\n]+)"|“([^”\n]+)”|`([^`\n]+)`|(?<!\p{L})'([^'\n]+)'(?!\p{L})/gu;
/** snake_case, camelCase, file names, paths and dotted names. */
const IDENTIFIER =
  /[\p{L}\p{N}_$]+(?:[._/][\p{L}\p{N}_$]+)+|\b\p{Ll}+\p{Lu}[\p{L}\p{N}]*|\b\w+\(\)/gu;
/** Also keeps the signs in names such as C++ and C#. */
const WORD = /[\p{L}\p{N}][\p{L}\p{M}\p{N}_'’-]*[+#]*/gu;
/** An amount with a currency sign equals one with the name of the currency. */
const CURRENCY_SIGN = /[₹$€](?=\s?\d)/g;
const CURRENCIES: Record<string, string> = { '₹': 'rupees', $: 'dollars', '€': 'euros' };
const OUTSIDE_LATIN = /[^\p{Script=Latin}\p{Script=Common}\p{Script=Inherited}]/u;

/** "One" is missing on purpose, because it is rarely meant as a number. */
const NUMBER_WORDS = new Map(
  'zero _ two three four five six seven eight nine ten eleven twelve'
    .split(' ')
    .map((word, value) => [word, String(value)]),
);

function analyse(text: string): Analysis {
  const phrases = new Set<string>();
  for (const match of text.matchAll(QUOTED)) {
    phrases.add((match[1] ?? match[2] ?? match[3] ?? match[4] ?? '').trim().toLowerCase());
  }
  for (const [identifier] of text.matchAll(IDENTIFIER)) phrases.add(identifier.toLowerCase());

  const numbers = new Set(
    Array.from(text.matchAll(NUMBER), ([number]) => String(Number(number.replaceAll(',', '')))),
  );
  const sequence: string[] = [];
  const names = new Set<string>();
  for (const { 0: raw, index } of text.matchAll(WORD)) {
    const word = normalise(raw);
    sequence.push(word);
    const number = NUMBER_WORDS.get(word);
    if (number) numbers.add(number);
    if (OUTSIDE_LATIN.test(raw)) names.add(word);
    else if (/^\p{Lu}/u.test(raw) && word !== 'i' && !startsSentence(text, index)) names.add(word);
  }
  const currencies = Array.from(text.matchAll(CURRENCY_SIGN), ([sign]) => CURRENCIES[sign] ?? sign);
  return {
    text: text.toLowerCase(),
    words: new Set([...sequence, ...currencies]),
    sequence,
    numbers,
    negated: NEGATION.test(text),
    excludes: EXCLUSION.test(text),
    names,
    phrases,
  };
}

/** "France's" and "France" are the same name, and "I'm" is just "I". */
function normalise(word: string): string {
  return word.toLowerCase().replace(/['’](?:s|m|ve|ll|d|re)?$/, '');
}

function startsSentence(text: string, index: number): boolean {
  return /(?:^|[.!?:\n])["“'(\s]*$/.test(text.slice(Math.max(0, index - 10), index));
}

function covers(container: Analysis, other: Analysis): boolean {
  return (
    [...other.names].every((name) => container.words.has(name)) &&
    [...other.phrases].every((phrase) => container.text.includes(phrase))
  );
}

function sameSet(a: Set<string>, b: Set<string>): boolean {
  return a.size === b.size && [...a].every((item) => b.has(item));
}

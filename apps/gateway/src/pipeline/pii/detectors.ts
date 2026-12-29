import { iban, luhn, verhoeff } from './checksums.js';

/** Most specific first. The order decides when two findings have the same length. */
export const PII_TYPES = [
  'SECRET',
  'AADHAAR',
  'CARD',
  'IBAN',
  'PAN',
  'EMAIL',
  'UPI_ID',
  'IPV4',
  'PHONE',
] as const;
export type PiiType = (typeof PII_TYPES)[number];

export interface PiiSpan {
  start: number;
  end: number;
  type: PiiType;
  value: string;
}

const UPI_HANDLES = [
  'apl',
  'axisb',
  'axl',
  'barodampay',
  'cnrb',
  'fbl',
  'freecharge',
  'hdfcbank',
  'ibl',
  'icici',
  'idfcbank',
  'ikwik',
  'jupiteraxis',
  'kotak',
  'okaxis',
  'okhdfcbank',
  'okicici',
  'oksbi',
  'paytm',
  'pnb',
  'postbank',
  'ptaxis',
  'pthdfc',
  'ptsbi',
  'ptyes',
  'sbi',
  'upi',
  'wahdfcbank',
  'waicici',
  'wasbi',
  'ybl',
  'yapl',
  'yesbank',
];

const SECRETS = [
  // OpenAI, Anthropic and similar
  String.raw`sk-[\w-]{16,}`,
  // AWS access key ids
  String.raw`(?:AKIA|ASIA)[0-9A-Z]{16}(?![0-9A-Z])`,
  // GitHub
  String.raw`gh[opsur]_[0-9A-Za-z]{30,}`,
  String.raw`github_pat_\w{30,}`,
  // Slack
  String.raw`xox[abeprs]-[\w-]{10,}`,
  // Google, Groq, Relay
  String.raw`AIza[\w-]{35}`,
  String.raw`gsk_[0-9A-Za-z]{20,}`,
  String.raw`rk_live_[0-9A-Za-z]{32}`,
];

/**
 * Repetitions are bounded and neighbouring parts cannot match the same characters, so long or
 * hostile inputs do not cause excessive backtracking.
 */
const PATTERNS: Record<PiiType, { regex: RegExp; accept?: (value: string) => boolean }> = {
  SECRET: {
    regex: new RegExp(
      // An unfinished private key is hidden up to the end of the text.
      String.raw`(?<![\w-])(?:${SECRETS.join('|')})|-----BEGIN [A-Z ]{0,30}PRIVATE KEY-----(?:[^-]|-(?!----END))*(?:-----END [A-Z ]{0,30}PRIVATE KEY-----)?`,
      'g',
    ),
  },
  AADHAAR: {
    regex: /(?<![\w.-])[2-9]\d{3}([ -]?)\d{4}\1\d{4}(?![\w-]|\.\d)/g,
    accept: (value) => verhoeff(digitsOf(value)),
  },
  CARD: {
    // Card numbers start with 2 to 6. This also leaves out millisecond timestamps.
    regex: /(?<![\w.-])[2-6](?:[ -]?\d){12,18}(?![\w-]|\.\d)/g,
    accept: (value) => luhn(digitsOf(value)),
  },
  IBAN: {
    regex: /(?<!\w)[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){2,7}(?: ?[A-Z0-9]{1,3})?(?!\w)/g,
    accept: (value) => iban(value.replaceAll(' ', '')),
  },
  PAN: { regex: /(?<!\w)[A-Z]{5}\d{4}[A-Z](?!\w)/g },
  EMAIL: {
    regex:
      /(?<![\w.%+-])[\w%+-](?:[\w.%+-]{0,63})@(?:[a-z0-9](?:[a-z0-9-]{0,62})\.){1,8}[a-z]{2,24}(?![\w-])/gi,
  },
  UPI_ID: {
    regex: new RegExp(
      String.raw`(?<![\w.-])[\w.-]{2,64}@(?:${UPI_HANDLES.join('|')})(?![\w-]|\.[a-z])`,
      'gi',
    ),
  },
  IPV4: {
    regex:
      /(?<![\w.])(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)(?![\w]|\.\d)/g,
  },
  PHONE: {
    regex: new RegExp(
      [
        // India: ten digits starting with 6 to 9, optionally after +91, 91 or 0.
        String.raw`(?<![\w.+-])(?:(?:\+?91|0)[ -]?)?[6-9]\d(?:[ -]?\d){8}(?![\w-]|\.\d)`,
        // International: a plus sign and 8 to 15 digits.
        String.raw`(?<![\w+])\+[1-9](?:[ .-]?\(?\d\)?){7,14}(?![\w-]|\.\d)`,
      ].join('|'),
      'g',
    ),
  },
};

const digitsOf = (value: string) => value.replace(/\D/g, '');

/** Finds personal data and secrets. The result is sorted and has no overlaps. */
export function detectPii(text: string): PiiSpan[] {
  const found = PII_TYPES.flatMap((type) => {
    const { regex, accept } = PATTERNS[type];
    return Array.from(text.matchAll(regex))
      .filter(([value]) => !accept || accept(value))
      .map(({ 0: value, index }) => ({ type, value, start: index, end: index + value.length }));
  });
  // The sort is stable, so equally long findings stay in the order of PII_TYPES.
  found.sort((a, b) => b.end - b.start - (a.end - a.start));
  const kept: PiiSpan[] = [];
  const covered = new Uint8Array(text.length);
  for (const span of found) {
    // Longer findings come first, so one that overlaps this span covers one of its ends.
    if (covered[span.start] || covered[span.end - 1]) continue;
    covered.fill(1, span.start, span.end);
    kept.push(span);
  }
  return kept.sort((a, b) => a.start - b.start);
}

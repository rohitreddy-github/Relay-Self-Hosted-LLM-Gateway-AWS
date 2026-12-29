import { describe, expect, it } from 'vitest';
import { detectPii, type PiiType } from './detectors.js';

/** Built from pieces, so that secret scanners do not mistake the examples for real keys. */
const j = (...parts: string[]) => parts.join('');
const alnum = 'aB3dE5fG7hJ9kL1mN3pQ5rS7tU9vW1xY3zA5bC7d';
const upper = 'Q3EGRIW7ZK5NTX4B';

/** In positive examples the expected finding stands between « and ». */
const CASES: Record<PiiType, { positive: string[]; negative: string[] }> = {
  EMAIL: {
    positive: [
      '«rohit@example.com»',
      'Mail «a@b.co» now',
      'Write to «first.last@example.com».',
      '«user+tag@gmail.com», thanks',
      '<«someone@mail.example.co.in»>',
      '«UPPER@EXAMPLE.COM»',
      'mailto:«info@my-company.org»',
      '(«x_y@sub.domain.example»)',
      '"«99problems@example.net»"',
      'email=«percent%name@example.com»&x=1',
      'नमस्ते «ravi@example.in» जी',
      'a,«b@example.com»,c',
      '«user-name@example.museum»!',
      'From: «no-reply@accounts.example.com»\nTo: me',
      'Is it «q@example.io»?',
    ],
    negative: [
      'user@localhost',
      '@example.com',
      'user@',
      'user @ example.com',
      'user@.com',
      'user@example',
      'user@example.c',
      'a@b',
      'npm i @types/node@22.1.0',
      'see @mention in chat',
      'git@github',
      '5 @ 3.50 each',
      'user@-example.com',
      'foo@@example.com',
      'user(at)example.com',
    ],
  },
  PHONE: {
    positive: [
      '«9876543210»',
      'Call «98765 43210» today',
      '«+91 98765 43210»',
      '«+91-9876543210»',
      '«+919876543210»',
      '«09876543210»',
      '«0 98765-43210»',
      '«919876543210»',
      'Phone: «6000012345».',
      '«987 654 3210»',
      '«+1 (415) 555-2671»',
      '«+14155552671»',
      '«+44 20 7946 0958»',
      '«+49 30 901820»',
      '«+971-50-123-4567», Dubai',
    ],
    negative: [
      '5876543210',
      '987654321',
      '98765432101234567890',
      'order A9876543210',
      '0.9876543210',
      '9876543210.55',
      '1234567890',
      '+1234567',
      '+0123456789',
      '2027-01-05 10:30',
      'pi is 3.14159265358979',
      'v9876543210',
      '9876543210abc',
      '12-9876543210',
      '560001',
    ],
  },
  CARD: {
    positive: [
      '«4111111111111111»',
      '«4242 4242 4242 4242»',
      '«4000-0566-5566-5556»',
      'Card «5555555555554444», exp 01/30',
      '«5105105105105100»',
      '«2223003122003222»',
      '«378282246310005»',
      '«3714 496353 98431»',
      '«6011111111111117».',
      '«6011 0009 9013 9424»',
      '(«3530111333300000»)',
      '«3566002020360505»',
      '«30569309025904»',
      '«36227206271667»',
      '«4222222222222»',
    ],
    negative: [
      '4111111111111112',
      '4242 4242 4242 4243',
      '1798518147000',
      '1111111111111117',
      '411111111111',
      '41111111111111111111',
      'A4111111111111111',
      '4111111111111111B',
      '0.4111111111111111',
      '4111111111111111.5',
      '4111  1111  1111  1111',
      '4111_1111_1111_1111',
      '9111111111111111',
      '5555555555554445',
      '378282246310006',
    ],
  },
  AADHAAR: {
    positive: [
      '«726018159082»',
      '«5016 6131 8603»',
      '«3390-9960-3089»',
      'Aadhaar: «446281948213».',
      '«5518 1909 3782»',
      '(«857975432313»)',
      'my number is «6875 7491 1868», ok?',
      '«452760189555»',
      '«7979-7114-7105»',
      'आधार «697465075295»',
      '«3703 4236 6710»',
      '"«476842684653»"',
      'uid=«726018159082»&x',
      '«5016-6131-8603»!',
      'A: «446281948213»\nB',
    ],
    negative: [
      '726018159083',
      '5016 6131 8604',
      '3390-9960-3080',
      '126018159082',
      '026018159082',
      '72601815908',
      '5016-6131 8603',
      '5016 61318603',
      'X726018159082',
      '726018159082X',
      '1.726018159082',
      '726018159082.5',
      '7260 1815 90820',
      '726 018 159 082',
      '726018_159082',
    ],
  },
  PAN: {
    positive: [
      '«ABCPE1234F»',
      'PAN «AAAPL1234C»',
      '«BNZPM2501F».',
      '(«AAACR5055K»)',
      'pan:«AABCU9603R»',
      '«ABCPE1234F», «XYZPK9876L»',
      '"«AFZPK7190K»"',
      'My PAN is «AAAPZ1234C»!',
      '«CGDPK2345M»?',
      'पैन «DEFPR5678T»',
      'A/«GHIPS4321Q»',
      '«JKLPT8765R»\n',
      'x=«MNOPV1357W»;',
      '«PQRPA2468B»-',
      '#«STUPC9753D»',
    ],
    negative: [
      'ABCPE1234',
      'ABCP1234F',
      'ABCPE12345',
      'ABCPE123F',
      'abcpe1234f',
      'ABCPE1234FG',
      'XABCPE1234F',
      'ABCPE 1234 F',
      'ABCPE-1234-F',
      'ABCPE1234f',
      '1ABCPE1234F',
      'ABCPE1234F_x',
      'ABC1E1234F',
      'HTTPS2024',
      'ABCPEI234F',
    ],
  },
  IPV4: {
    positive: [
      '«192.168.1.1»',
      'ping «8.8.8.8»',
      '«255.255.255.255»',
      '«0.0.0.0»',
      'http://«10.0.0.1»:8080/x',
      '«127.0.0.1».',
      '(«172.16.254.1»)',
      '«1.2.3.4», «5.6.7.8»',
      '«203.0.113.195»/24',
      'from «100.64.0.1» port 22',
      '"«198.51.100.7»"',
      'ip=«192.0.2.44»&a',
      '[«10.10.10.10»]',
      '«249.250.199.99»!',
      'host «169.254.169.254»\n',
    ],
    negative: [
      '256.1.1.1',
      '1.2.3',
      '1.2.3.4.5',
      '192.168.1.300',
      '192.168.1',
      'v1.2.3.4',
      '1.2.3.4a',
      '999.999.999.999',
      '1..2.3.4',
      '1.2.3.',
      '10,0,0,1',
      '1 .2.3.4',
      '1234.1.1.1',
      '1.1.1.1234',
      '3.14',
    ],
  },
  SECRET: {
    positive: [
      `«${j('sk-', alnum)}»`,
      `key «${j('sk-proj-', alnum)}».`,
      `«${j('sk-ant-api03-', alnum)}»`,
      `«${j('AKIA', upper)}»`,
      `«${j('ASIA', upper)}»`,
      `«${j('ghp_', alnum)}»`,
      `«${j('gho_', alnum)}»`,
      `«${j('github_pat_', alnum)}»`,
      `«${j('xoxb-', '123456789012-', alnum)}»`,
      `«${j('xoxp-', alnum)}»`,
      `«${j('AIza', alnum.slice(0, 35))}»`,
      `«${j('gsk_', alnum)}»`,
      `«${j('rk_live_', alnum.slice(0, 32))}»`,
      `«${j('-----BEGIN RSA ', 'PRIVATE KEY-----\nab-c+/=\n-----END RSA ', 'PRIVATE KEY-----')}» done`,
      `cut: «${j('-----BEGIN ', 'PRIVATE KEY-----\nabc')}»`,
    ],
    negative: [
      'sk-short',
      'task-force-one-is-ready-to-go-now',
      j('AKIA', 'SHORT'),
      j('AKIA', upper, 'X'),
      j('akia', upper.toLowerCase()),
      'ghp_short',
      'xoxb-1',
      'AIza-short',
      '-----BEGIN PUBLIC KEY-----\nabc',
      '-----BEGIN CERTIFICATE-----',
      'BEGIN PRIVATE KEY',
      'rk_live_tooShort',
      j('ask-', alnum),
      'gsk_x',
      'github_pat_x',
    ],
  },
  IBAN: {
    positive: [
      '«GB82WEST12345698765432»',
      '«GB82 WEST 1234 5698 7654 32»',
      '«DE89370400440532013000»',
      '«DE89 3704 0044 0532 0130 00»',
      '«FR1420041010050500013M02606»',
      '«NL91ABNA0417164300».',
      '«ES9121000418450200051332»',
      '(«IT60X0542811101000000123456»)',
      '«CH9300762011623852957»',
      '«BE68539007547034»',
      '«AT611904300234573201»',
      '«SE4550000000058398257466»',
      '«NO9386011117947»',
      '«PL61109010140000071219812874»',
      'to «AE070331234567890123456», thanks',
    ],
    negative: [
      'GB82WEST12345698765433',
      'DE89370400440532013001',
      'GB00WEST12345698765432',
      'gb82west12345698765432',
      'XGB82WEST12345698765432',
      'GB82WEST',
      'DE89',
      'NL91ABNA0417164301',
      'GB82_WEST_1234_5698_7654_32',
      'BE68539007547035',
      'AB12CDEF34567890',
      'FR1420041010050500013M02607',
      'CH9300762011623852958',
      'NO9386011117948',
      'GB82WEST12345698765432x',
    ],
  },
  UPI_ID: {
    positive: [
      '«rohit@okaxis»',
      'Pay «name.surname@ybl» now',
      '«9876543210@paytm»',
      '«shop@upi».',
      '«user-1@oksbi»',
      '(«abc@okhdfcbank»)',
      '«ravi_k@okicici», thanks',
      '«someone@axl»',
      '«me.too@ibl»?',
      '«store@icici»!',
      'vpa=«buyer@apl»&am=10',
      '«UPPER@YBL»',
      '«ab@sbi»',
      '"«merchant@kotak»"',
      'upi: «cafe.coffee@hdfcbank»\n',
    ],
    negative: [
      'a@ybl',
      'user@unknownbank',
      '@ybl',
      'user @ybl',
      'user@ yb',
      'user@yblx',
      'user@ybl_1',
      'user@paytmmall',
      'user@okax',
      'see @paytm offers',
      'x@y',
      'user@ybl-test',
      'user#ybl',
      'user@@ybl',
      'user@upi2',
    ],
  },
};

describe.each(Object.entries(CASES) as [PiiType, (typeof CASES)[PiiType]][])(
  '%s',
  (type, { positive, negative }) => {
    it('has enough examples', () => {
      expect(positive.length).toBeGreaterThanOrEqual(15);
      expect(negative.length).toBeGreaterThanOrEqual(15);
    });

    it.each(positive)('finds %j', (marked) => {
      const expected = Array.from(marked.matchAll(/«([^»]*)»/g), (match) => match[1]);
      const text = marked.replace(/[«»]/g, '');
      const spans = detectPii(text);
      expect(spans.map((span) => [span.type, span.value])).toEqual(
        expected.map((value) => [type, value]),
      );
      for (const span of spans) expect(text.slice(span.start, span.end)).toBe(span.value);
    });

    it.each(negative)('ignores %j', (text) => {
      expect(detectPii(text).filter((span) => span.type === type)).toEqual([]);
    });
  },
);

describe('detectPii', () => {
  it('prefers the longest finding when several overlap', () => {
    // The first part alone would be a UPI handle, and the digits a phone number.
    expect(detectPii('9876543210@paytm')).toMatchObject([{ type: 'UPI_ID' }]);
    expect(detectPii('9876543210@upi.example.com')).toMatchObject([{ type: 'EMAIL' }]);
  });

  it('prefers the type with a checksum for equally long findings', () => {
    // Also a valid Indian mobile number with its country code.
    const both = Array.from({ length: 100 }, (_, i) => `91987654${String(i).padStart(4, '0')}`);
    const types = both.map((text) => detectPii(text)[0]?.type);
    expect(new Set(types)).toEqual(new Set(['AADHAAR', 'PHONE']));
  });

  it('returns several findings in the order of the text', () => {
    const text = 'IP 10.0.0.1, mail a@example.com, call 9876543210';
    expect(detectPii(text).map((span) => span.type)).toEqual(['IPV4', 'EMAIL', 'PHONE']);
  });

  it.each([
    ['digits', '4'.repeat(200_000)],
    ['spaced digits', '4 '.repeat(100_000)],
    ['letters', 'a'.repeat(200_000)],
    ['at signs', 'a@'.repeat(100_000)],
    ['domains', `x@${'a.'.repeat(100_000)}`],
    ['dashes', '-'.repeat(200_000)],
    ['key headers', '-----BEGIN PRIVATE KEY-----'.repeat(7000)],
    ['emails', 'ab@c.de '.repeat(25_000)],
    ['capitals', 'AB12 '.repeat(40_000)],
  ])('stays fast for 200 KB of %s', (_name, text) => {
    const startedAt = performance.now();
    detectPii(text);
    expect(performance.now() - startedAt).toBeLessThan(1000);
  });
});

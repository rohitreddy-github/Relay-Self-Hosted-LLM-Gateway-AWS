import { describe, expect, it } from 'vitest';
import {
  formatAgo,
  formatCount,
  formatMoney,
  formatMs,
  formatShare,
  inputToMicro,
  inputToNumber,
  microToInput,
} from './format.js';

describe('formatting', () => {
  it.each([
    [0, '$0'],
    [32, '$0.000032'],
    [500_000, '$0.50'],
    [150_000, '$0.15'],
    [2_500_000, '$2.50'],
    [12_300_000_000, '$12.3K'],
  ])('shows %d micro-dollars as %s', (micro, text) => {
    expect(formatMoney(micro)).toBe(text);
  });

  it.each([
    [null, '–'],
    [1.234, '1.2 ms'],
    [340.4, '340 ms'],
    [1500, '1.50 s'],
  ])('shows a duration of %s as %s', (ms, text) => {
    expect(formatMs(ms)).toBe(text);
  });

  it.each([
    [0, 0, '–'],
    [0, 5, '0%'],
    [5, 5, '100%'],
    [1, 3, '33.3%'],
    [1, 5000, '<0.1%'],
  ])('shows %d of %d as %s', (part, total, text) => {
    expect(formatShare(part, total)).toBe(text);
  });

  it('shortens only large counts', () => {
    expect(formatCount(9999)).toBe('9,999');
    expect(formatCount(1_250_000)).toBe('1.3M');
  });

  it('shows how long ago something was', () => {
    const now = Date.parse('2026-01-02T00:00:00Z');
    expect(formatAgo(null, now)).toBe('never');
    expect(formatAgo('2026-01-01T23:59:30Z', now)).toBe('just now');
    expect(formatAgo('2026-01-01T23:15:00Z', now)).toBe('45 min ago');
    expect(formatAgo('2026-01-01T21:00:00Z', now)).toBe('3 h ago');
    expect(formatAgo('2025-12-30T00:00:00Z', now)).toBe('3 d ago');
  });
});

describe('form fields', () => {
  it('reads an empty field as no limit, but keeps zero', () => {
    expect(inputToMicro(' ')).toBeNull();
    expect(inputToNumber('')).toBeNull();
    expect(inputToMicro('0')).toBe(0);
  });

  it('gives back the amount that was saved', () => {
    expect(inputToMicro(microToInput(1_100_000))).toBe(1_100_000);
    expect(inputToMicro('0.1')).toBe(100_000);
    expect(microToInput(null)).toBe('');
  });
});

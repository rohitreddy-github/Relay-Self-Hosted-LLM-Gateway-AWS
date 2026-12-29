import { describe, expect, it } from 'vitest';
import { costMicro } from './cost.js';

const mockA = { inputPriceMicroPerMtok: 500_000, outputPriceMicroPerMtok: 1_500_000 };

describe('costMicro', () => {
  it.each([
    [1_000_000, 0, 500_000],
    [0, 1_000_000, 1_500_000],
    [100, 60, 140],
    [1, 0, 1],
    [0, 0, 0],
  ])('%i prompt and %i completion tokens cost %i', (prompt, completion, expected) => {
    expect(costMicro(mockA, prompt, completion)).toBe(expected);
  });

  it('adds both sides before rounding', () => {
    const price = { inputPriceMicroPerMtok: 400_000, outputPriceMicroPerMtok: 400_000 };
    expect(costMicro(price, 1, 1)).toBe(1);
  });
});

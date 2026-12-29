export interface Price {
  inputPriceMicroPerMtok: number;
  outputPriceMicroPerMtok: number;
}

/** Cost in micro-USD, rounded once at the end so that small requests do not lose precision. */
export function costMicro(price: Price, promptTokens: number, completionTokens: number): number {
  return Math.round(
    (promptTokens * price.inputPriceMicroPerMtok +
      completionTokens * price.outputPriceMicroPerMtok) /
      1_000_000,
  );
}

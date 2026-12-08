export interface TokenPricingRate {
  inputCostPerMillionUsd: number;
  outputCostPerMillionUsd: number;
}

export function calculateTokenCostUsd(
  rate: TokenPricingRate,
  inputTokens: number,
  outputTokens: number,
): number {
  const safeIn = Math.max(0, Math.floor(inputTokens));
  const safeOut = Math.max(0, Math.floor(outputTokens));
  return (
    (safeIn * rate.inputCostPerMillionUsd + safeOut * rate.outputCostPerMillionUsd) / 1_000_000
  );
}

/**
 * Cost of a completed turn in USD, or `null` when the route carries no price.
 * Callers must treat `null` as "unknown", never as free, so spend guards stay fail-closed.
 */
export function estimateRouteCostUsd(
  route: { pricing?: TokenPricingRate },
  inputTokens: number,
  outputTokens: number,
): number | null {
  if (!route.pricing) return null;
  return calculateTokenCostUsd(route.pricing, inputTokens, outputTokens);
}

export function assertWithinCaps(params: {
  chatSpentUsd: number;
  daySpentUsd: number;
  estimatedUsd: number;
  perChatCapUsd: number;
  perDayCapUsd: number;
}): void {
  if (
    !Number.isFinite(params.perChatCapUsd) ||
    params.perChatCapUsd <= 0 ||
    !Number.isFinite(params.perDayCapUsd) ||
    params.perDayCapUsd <= 0
  ) {
    throw new Error('Spend caps must be positive finite numbers');
  }
  if (
    params.chatSpentUsd + params.estimatedUsd > params.perChatCapUsd ||
    params.daySpentUsd + params.estimatedUsd > params.perDayCapUsd
  ) {
    throw new Error('Estimated cost would exceed the chat or daily cap');
  }
}

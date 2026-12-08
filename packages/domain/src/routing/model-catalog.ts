import type { ModelProvider } from './model-routing.js';

/**
 * Prices we have verified from a primary source, in USD per million tokens.
 * This is a *reference* catalogue, not a routing default: a deployment must opt in by
 * putting the entry into its tier configuration. Unknown models have no price, and the
 * spend guard treats "no price" as "cannot authorise", never as free.
 */
export interface ModelPriceEntry {
  modelId: string;
  provider: ModelProvider;
  inputCostPerMillionUsd: number;
  outputCostPerMillionUsd: number;
  cacheReadCostPerMillionUsd?: number;
  contextWindowTokens: number;
  source: string;
  asOf: string;
}

export const PRICE_CATALOG_AS_OF = '2026-12-04';

export const MODEL_PRICE_CATALOG: readonly ModelPriceEntry[] = [
  {
    modelId: 'global.amazon.ergo-1.0',
    provider: 'bedrock',
    inputCostPerMillionUsd: 1.0,
    outputCostPerMillionUsd: 3.0,
    cacheReadCostPerMillionUsd: 0.03,
    contextWindowTokens: 1_000_000,
    source:
      'https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-amazon-ergo-1-0.html',
    asOf: '2026-12-04',
  },
  {
    modelId: 'us.amazon.ergo-1.0',
    provider: 'bedrock',
    inputCostPerMillionUsd: 1.1,
    outputCostPerMillionUsd: 3.3,
    cacheReadCostPerMillionUsd: 0.033,
    contextWindowTokens: 1_000_000,
    source:
      'https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-amazon-ergo-1-0.html',
    asOf: '2026-12-04',
  },
];

export function findModelPrice(modelId: string): ModelPriceEntry | undefined {
  return MODEL_PRICE_CATALOG.find((entry) => entry.modelId === modelId);
}

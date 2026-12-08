import type { TokenPricingRate } from './spend-guard.js';

export const TIERS = ['default', 'fallback', 'reasoning'] as const;
export type RoutingTier = (typeof TIERS)[number] | 'test';

/**
 * A route target names the model and, optionally, where it is served and what it costs.
 * Plain strings stay supported so existing deployments keep working unchanged.
 */
export const MODEL_PROVIDERS = ['openrouter', 'bedrock', 'openai-compatible', 'local'] as const;
export type ModelProvider = (typeof MODEL_PROVIDERS)[number];

export interface ModelRouteTarget {
  model: string;
  provider?: ModelProvider;
  pricing?: TokenPricingRate;
}

export type ModelRouteEntry = string | ModelRouteTarget;

export const TIER_LABELS: Record<RoutingTier, string> = {
  default: 'Routine',
  fallback: 'Fallback',
  reasoning: 'Reasoning',
  test: 'Test',
};

export const MAX_FALLBACKS = 1;
export const FALLBACK_ELIGIBLE = new Set(['overloaded', 'server_error', 'timeout']);

export const ROUTE_REFUSAL_REASONS = {
  budget_unavailable: 'Paid models stay off until Aura budget authorization is in place.',
  budget_reached: 'Budget reached. Aura did not send this request.',
  model_not_permitted: 'Model not permitted. Aura only uses the models set up for it.',
  model_unavailable: 'Model unavailable. No permitted model can take this request right now.',
  capability_unavailable: 'Requested capability unavailable on the permitted models.',
  test_route_off: 'The experimental test model is switched off on this deployment.',
  cancelled: 'Stopped. Nothing more was sent.',
} as const;

export type RouteRefusalKind = keyof typeof ROUTE_REFUSAL_REASONS;

export class RouteRefused extends Error {
  readonly kind: RouteRefusalKind;
  readonly userMessage: string;

  constructor(kind: RouteRefusalKind) {
    const userMessage = ROUTE_REFUSAL_REASONS[kind];
    super(`AURA_ROUTE_REFUSED[${kind}]: ${userMessage}`);
    this.name = 'RouteRefused';
    this.kind = kind;
    this.userMessage = userMessage;
  }
}

export interface ModelRouteConfig {
  tiers: Partial<Record<'default' | 'fallback' | 'reasoning', ModelRouteEntry>>;
  testRouteModel?: ModelRouteEntry;
  testRouteEnabled?: boolean;
  /** Provider for entries that do not name one. Defaults to OpenRouter for compatibility. */
  defaultProvider?: ModelProvider;
}

export interface EvaluatedRoute {
  tier: RoutingTier;
  model: string;
  paid: boolean;
  provider: string;
  label: string;
  pricing?: TokenPricingRate;
}

export type BudgetAuthorizer = (route: EvaluatedRoute) => boolean;

function resolveTarget(
  entry: ModelRouteEntry,
  defaultProvider: ModelProvider,
): { model: string; provider: ModelProvider; pricing?: TokenPricingRate } {
  if (typeof entry === 'string') {
    return { model: entry, provider: defaultProvider };
  }
  return {
    model: entry.model,
    provider: entry.provider ?? defaultProvider,
    pricing: entry.pricing,
  };
}

/**
 * Mirrors `tools/aura_model_routing.py`:
 * Paid tiers stay refused unless an authoritative budget authorizer explicitly approves them.
 * Test route is off unless `testRouteEnabled` is explicitly true.
 *
 * Adding a provider (for example Amazon Ergo on Bedrock, or a self-hosted vLLM endpoint)
 * is a configuration change, not an architecture change: the domain keeps deciding *whether*
 * a route may run, never *how* a provider streams tokens.
 */
export function evaluateRoute(params: {
  config: ModelRouteConfig;
  tier: RoutingTier;
  budgetAuthorizer?: BudgetAuthorizer;
}): EvaluatedRoute {
  const { config, tier, budgetAuthorizer } = params;
  const defaultProvider = config.defaultProvider ?? 'openrouter';

  if (tier === 'test') {
    if (!config.testRouteEnabled || !config.testRouteModel) {
      throw new RouteRefused('test_route_off');
    }
    const target = resolveTarget(config.testRouteModel, defaultProvider);
    return {
      tier: 'test',
      model: target.model,
      paid: false,
      provider: target.provider,
      label: `${TIER_LABELS.test} · ${target.model}`,
      ...(target.pricing ? { pricing: target.pricing } : {}),
    };
  }

  const entry = config.tiers[tier];
  if (!entry) {
    throw new RouteRefused('model_unavailable');
  }

  const target = resolveTarget(entry, defaultProvider);
  const candidate: EvaluatedRoute = {
    tier,
    model: target.model,
    paid: true,
    provider: target.provider,
    label: `${TIER_LABELS[tier]} · ${target.model}`,
    ...(target.pricing ? { pricing: target.pricing } : {}),
  };

  if (!budgetAuthorizer) {
    throw new RouteRefused('budget_unavailable');
  }
  if (!budgetAuthorizer(candidate)) {
    throw new RouteRefused('budget_reached');
  }
  return candidate;
}

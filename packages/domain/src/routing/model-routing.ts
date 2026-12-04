export const TIERS = ['default', 'fallback', 'reasoning'] as const;
export type RoutingTier = (typeof TIERS)[number] | 'test';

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
  tiers: Partial<Record<'default' | 'fallback' | 'reasoning', string>>;
  testRouteModel?: string;
  testRouteEnabled?: boolean;
}

export interface EvaluatedRoute {
  tier: RoutingTier;
  model: string;
  paid: boolean;
  provider: string;
  label: string;
}

export type BudgetAuthorizer = (route: EvaluatedRoute) => boolean;

/**
 * Mirrors `tools/aura_model_routing.py`:
 * Paid tiers stay refused unless an authoritative budget authorizer explicitly approves them.
 * Test route is off unless `testRouteEnabled` is explicitly true.
 */
export function evaluateRoute(params: {
  config: ModelRouteConfig;
  tier: RoutingTier;
  budgetAuthorizer?: BudgetAuthorizer;
}): EvaluatedRoute {
  const { config, tier, budgetAuthorizer } = params;

  if (tier === 'test') {
    if (!config.testRouteEnabled || !config.testRouteModel) {
      throw new RouteRefused('test_route_off');
    }
    return {
      tier: 'test',
      model: config.testRouteModel,
      paid: false,
      provider: 'openrouter',
      label: `${TIER_LABELS.test} · ${config.testRouteModel}`,
    };
  }

  const model = config.tiers[tier];
  if (!model) {
    throw new RouteRefused('model_unavailable');
  }

  const candidate: EvaluatedRoute = {
    tier,
    model,
    paid: true,
    provider: 'openrouter',
    label: `${TIER_LABELS[tier]} · ${model}`,
  };

  if (!budgetAuthorizer) {
    throw new RouteRefused('budget_unavailable');
  }
  if (!budgetAuthorizer(candidate)) {
    throw new RouteRefused('budget_reached');
  }
  return candidate;
}

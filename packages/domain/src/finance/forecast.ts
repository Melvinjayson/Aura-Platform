import { resolveCurrency, sumMinor } from './money.js';

export interface ForecastInput {
  openingBalanceMinor: number;
  /** Net cash movement for each future month, starting with the next month. */
  monthlyNetFlowsMinor: readonly number[];
  currency: string;
}

export interface ForecastPoint {
  /** 1-based month index into `monthlyNetFlowsMinor`. */
  month: number;
  netFlowMinor: number;
  closingBalanceMinor: number;
}

export interface ForecastResult {
  currency: string;
  openingBalanceMinor: number;
  points: ForecastPoint[];
  lowest: ForecastPoint;
  endBalanceMinor: number;
}

export interface Scenario {
  id: string;
  label: string;
  input: ForecastInput;
}

export interface ScenarioOutcome {
  id: string;
  label: string;
  endBalanceMinor: number;
  lowestBalanceMinor: number;
  points: ForecastPoint[];
}

export interface ScenarioComparison {
  outcomes: ScenarioOutcome[];
  bestId: string;
  worstId: string;
}

/**
 * Straight-line cash forecast from integer minor units. Deterministic by construction: the same
 * opening balance and monthly nets always produce the same closing balances, and the lowest point
 * is included because an end-of-period positive balance can still hide a mid-period shortfall.
 */
export function forecastCash(input: ForecastInput): ForecastResult {
  const currency = resolveCurrency(input.currency).code;
  if (!Number.isSafeInteger(input.openingBalanceMinor)) {
    throw new Error('openingBalanceMinor must be integer minor units');
  }
  if (input.monthlyNetFlowsMinor.length === 0 || input.monthlyNetFlowsMinor.length > 60) {
    throw new Error('Forecast needs between 1 and 60 months');
  }
  for (const flow of input.monthlyNetFlowsMinor) {
    if (!Number.isSafeInteger(flow)) throw new Error('Monthly net flows must be integer minor units');
  }

  let balance = input.openingBalanceMinor;
  const points: ForecastPoint[] = input.monthlyNetFlowsMinor.map((netFlowMinor, index) => {
    balance += netFlowMinor;
    if (!Number.isSafeInteger(balance)) throw new Error('Forecast balance out of range');
    return { month: index + 1, netFlowMinor, closingBalanceMinor: balance };
  });

  const lowest = points.reduce((low, point) =>
    point.closingBalanceMinor < low.closingBalanceMinor ? point : low,
  );

  return {
    currency,
    openingBalanceMinor: input.openingBalanceMinor,
    points,
    lowest,
    endBalanceMinor: points[points.length - 1]!.closingBalanceMinor,
  };
}

export function compareScenarios(scenarios: readonly Scenario[]): ScenarioComparison {
  if (scenarios.length === 0) throw new Error('At least one scenario is required');
  const ids = new Set<string>();
  const outcomes = scenarios.map((scenario) => {
    if (ids.has(scenario.id)) throw new Error(`Duplicate scenario id: ${scenario.id}`);
    ids.add(scenario.id);
    const result = forecastCash(scenario.input);
    return {
      id: scenario.id,
      label: scenario.label,
      endBalanceMinor: result.endBalanceMinor,
      lowestBalanceMinor: result.lowest.closingBalanceMinor,
      points: result.points,
    };
  });

  const ranked = [...outcomes].sort(
    (a, b) =>
      b.lowestBalanceMinor - a.lowestBalanceMinor ||
      b.endBalanceMinor - a.endBalanceMinor ||
      a.id.localeCompare(b.id),
  );
  return {
    outcomes,
    bestId: ranked[0]!.id,
    worstId: ranked[ranked.length - 1]!.id,
  };
}

/** Total net flow over the horizon; useful for a one-line brief figure. */
export function totalNetFlow(input: ForecastInput): number {
  return sumMinor(input.monthlyNetFlowsMinor);
}

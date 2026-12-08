/**
 * Currency-safe money handling for the finance wedge.
 *
 * Every amount is an integer in minor units (cents, pence, kobo). Parsing is string-based on
 * purpose: `Number('0.10') + Number('0.20')` is how reconciliation totals drift, and a finance
 * brief that cannot reproduce its own totals is not evidence.
 */

export class MoneyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MoneyError';
  }
}

export interface CurrencySpec {
  /** ISO-4217 code, upper-case. */
  code: string;
  /** Digits after the decimal separator. */
  minorUnits: number;
}

export const DEFAULT_CURRENCIES: readonly CurrencySpec[] = [
  { code: 'EUR', minorUnits: 2 },
  { code: 'GBP', minorUnits: 2 },
  { code: 'USD', minorUnits: 2 },
  { code: 'NGN', minorUnits: 2 },
  { code: 'JPY', minorUnits: 0 },
];

const CURRENCY_RE = /^[A-Z]{3}$/;

export function resolveCurrency(
  code: string,
  currencies: readonly CurrencySpec[] = DEFAULT_CURRENCIES,
): CurrencySpec {
  if (!CURRENCY_RE.test(code)) throw new MoneyError(`Invalid currency code: ${code}`);
  const spec = currencies.find((entry) => entry.code === code);
  if (!spec) throw new MoneyError(`Unsupported currency: ${code}`);
  return spec;
}

/**
 * Parses a human/CSV decimal into integer minor units without going through floating point.
 * Accepts `1,234.56`, `1234.5`, `(42.10)` and `-42.10`. Rejects more fraction digits than the
 * currency allows instead of silently rounding money.
 */
export function parseDecimalToMinor(
  input: string,
  currency: string,
  currencies: readonly CurrencySpec[] = DEFAULT_CURRENCIES,
): number {
  const spec = resolveCurrency(currency, currencies);
  let text = String(input).trim();
  if (text.length === 0) throw new MoneyError('Empty amount');

  let negative = false;
  if (text.startsWith('(') && text.endsWith(')')) {
    negative = true;
    text = text.slice(1, -1).trim();
  }
  if (text.startsWith('-')) {
    negative = !negative;
    text = text.slice(1).trim();
  } else if (text.startsWith('+')) {
    text = text.slice(1).trim();
  }

  // Grouping separators are cosmetic; everything else must be a digit or the decimal point.
  text = text.replace(/[,_\s]/g, '');
  if (!/^\d*(\.\d*)?$/.test(text) || !/\d/.test(text)) {
    throw new MoneyError(`Invalid amount: ${input}`);
  }

  const [whole = '', fraction = ''] = text.split('.');
  if (fraction.length > spec.minorUnits) {
    throw new MoneyError(
      `Too many decimal places for ${spec.code}: ${input} (max ${spec.minorUnits})`,
    );
  }
  if (text.split('.').length > 2) throw new MoneyError(`Invalid amount: ${input}`);

  const padded = fraction.padEnd(spec.minorUnits, '0');
  const digits = `${whole || '0'}${padded}`.replace(/^0+(?=\d)/, '');
  const value = Number(digits);
  if (!Number.isSafeInteger(value)) throw new MoneyError(`Amount out of range: ${input}`);
  return negative ? -value : value;
}

/** Renders minor units back to a plain decimal string, never using `toFixed` on a float input. */
export function formatMinor(
  amountMinor: number,
  currency: string,
  currencies: readonly CurrencySpec[] = DEFAULT_CURRENCIES,
): string {
  if (!Number.isSafeInteger(amountMinor)) throw new MoneyError('Amount must be integer minor units');
  const spec = resolveCurrency(currency, currencies);
  const negative = amountMinor < 0;
  const digits = String(Math.abs(amountMinor)).padStart(spec.minorUnits + 1, '0');
  const whole = digits.slice(0, digits.length - spec.minorUnits) || '0';
  const fraction = spec.minorUnits === 0 ? '' : `.${digits.slice(-spec.minorUnits)}`;
  return `${negative ? '-' : ''}${whole}${fraction}`;
}

export function sumMinor(values: readonly number[]): number {
  let total = 0;
  for (const value of values) {
    if (!Number.isSafeInteger(value)) throw new MoneyError('Amount must be integer minor units');
    total += value;
    if (!Number.isSafeInteger(total)) throw new MoneyError('Amount out of range');
  }
  return total;
}

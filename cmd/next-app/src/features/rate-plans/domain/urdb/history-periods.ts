import { isCalendarDate } from '@/lib/calendar-date';

const MAX_PERIODS = 12;
const isHistoryDate = (value: unknown): value is string => typeof value === 'string' && isCalendarDate(value);

export interface HistoryPeriodInput { label: string; from: string; to: string | null }
export type FixedInput = { label: string } | { name: string; buyRate: number; sellRate: number };
export type ParsedPeriod = HistoryPeriodInput & { fixed?: FixedInput };
const hasOnlyKeys = (value: Record<string, unknown>, allowed: string[]) => Object.keys(value).every(key => allowed.includes(key));

/** The owner's fixed comparison plan for a period, or an owner-facing reason it can't be saved. */
function parseFixed(value: unknown): FixedInput | string {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return 'Invalid request body.';
  const fixed = value as Record<string, unknown>;
  if ('label' in fixed) {
    if (!hasOnlyKeys(fixed, ['label']) || typeof fixed.label !== 'string' || !fixed.label) return 'Invalid request body.';
    return { label: fixed.label };
  }
  if (!hasOnlyKeys(fixed, ['name', 'buyRate', 'sellRate']) || typeof fixed.name !== 'string' || !fixed.name.trim()) return 'Invalid request body.';
  const { buyRate, sellRate = 0 } = fixed;
  if (typeof buyRate !== 'number' || !Number.isFinite(buyRate) || buyRate <= 0) return 'Enter a price per kWh.';
  if (typeof sellRate !== 'number' || !Number.isFinite(sellRate) || sellRate < 0) return 'Enter a price per kWh.';
  return { name: fixed.name, buyRate, sellRate };
}

/** The owner's periods, oldest first, or an owner-facing reason they can't be saved. */
export function parseHistoryPeriods(body: unknown): ParsedPeriod[] | string {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return 'Invalid request body.';
  const input = body as Record<string, unknown>;
  if (Object.keys(input).length !== 1 || !Array.isArray(input.periods)) return 'Invalid request body.';
  if (!input.periods.length) return 'Choose a rate plan.';
  if (input.periods.length > MAX_PERIODS) return `Choose at most ${MAX_PERIODS} rate plans.`;
  const periods: ParsedPeriod[] = [];
  for (const item of input.periods as unknown[]) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return 'Invalid request body.';
    if (!hasOnlyKeys(item as Record<string, unknown>, ['label', 'from', 'to', 'fixed'])) return 'Invalid request body.';
    const { label, from, to, fixed: rawFixed } = item as Record<string, unknown>;
    if (typeof label !== 'string' || !label || !isHistoryDate(from) || (to !== null && !isHistoryDate(to))) return 'Choose a valid rate plan and dates.';
    if (to !== null && from > to) return 'Each rate plan must end on or after its start.';
    const previous = periods.at(-1);
    if (previous && (previous.to === null || previous.to >= from)) return 'Rate plan dates can’t overlap.';
    const period: ParsedPeriod = { label, from, to };
    if (rawFixed !== undefined) {
      const fixed = parseFixed(rawFixed);
      if (typeof fixed === 'string') return fixed;
      period.fixed = fixed;
    }
    periods.push(period);
  }
  return periods;
}

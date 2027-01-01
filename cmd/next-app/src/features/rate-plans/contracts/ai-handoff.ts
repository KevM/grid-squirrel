import type { TariffPlanWriteInput } from '../domain/tariff-timeline';

export const AI_HANDOFF_SCHEMA = 'grid-squirrel-rate-plan-handoff/v1' as const;
export const AI_HANDOFF_FILENAME = 'grid-squirrel-rate-plan-check.md';
export const LEGACY_AI_HANDOFF_SCHEMA = 'pwusage-rate-plan-handoff/v1' as const;
export const MAX_PERIODS_PER_SCOPE = 12;
export const MAX_NOTES_OR_SOURCES = 10;

export interface RatePlanAiHandoffPayload {
  schema: typeof AI_HANDOFF_SCHEMA | typeof LEGACY_AI_HANDOFF_SCHEMA;
  utilityName: string | null;
  countryCode: string | null;
  currency: string;
  timeZone: string;
  historyStart: string;
  exportedAt: string;
  notes: string[];
  sources: string[];
  actualPeriods: TariffPlanWriteInput[];
  referencePeriods: TariffPlanWriteInput[];
}

export type ParsedRatePlanAiHandoff = Pick<RatePlanAiHandoffPayload,
  'notes' | 'sources' | 'actualPeriods' | 'referencePeriods'
> & { schema: typeof AI_HANDOFF_SCHEMA };

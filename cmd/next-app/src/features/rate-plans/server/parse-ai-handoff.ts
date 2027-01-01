import type { TariffSeasonInput } from '@/features/rate-plans/contracts/tariff-contract';
import {
  TariffValidationError,
  validateTariffPlanInput,
  type TariffPlanWriteInput,
} from '../domain/tariff-timeline';
import {
  AI_HANDOFF_SCHEMA,
  LEGACY_AI_HANDOFF_SCHEMA,
  MAX_PERIODS_PER_SCOPE,
  MAX_NOTES_OR_SOURCES,
  type ParsedRatePlanAiHandoff,
} from '../contracts/ai-handoff';

const MAX_RAW_INPUT_BYTES = 256 * 1024;
const MAX_NOTE_LENGTH = 500;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function requireHandoffInput(body: unknown): asserts body is Record<string, unknown> & { rawInput: string } {
  if (!isPlainObject(body) || typeof body.rawInput !== 'string') {
    throw new TariffValidationError('rawInput is required.');
  }
}

function extractJsonText(rawInput: string): string {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    throw new TariffValidationError('Paste the AI assistant response or JSON block to preview changes.');
  }
  if (Buffer.byteLength(trimmed, 'utf8') > MAX_RAW_INPUT_BYTES) {
    throw new TariffValidationError('The pasted input is too large (maximum 256 KB).');
  }

  const fenceRegex = /```(?:json)?\s*([\s\S]*?)```/gi;
  const candidates: string[] = [];
  let match: RegExpExecArray | null;
  while ((match = fenceRegex.exec(trimmed)) !== null) {
    const body = match[1].trim();
    if (body.startsWith('{')) {
      candidates.push(body);
    }
  }

  if (candidates.length > 0) {
    const matchingSchema = candidates.filter(c => c.includes(AI_HANDOFF_SCHEMA) || c.includes(LEGACY_AI_HANDOFF_SCHEMA));
    return (matchingSchema.at(-1) ?? candidates.at(-1)) as string;
  }

  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    return trimmed.slice(firstBrace, lastBrace + 1);
  }

  return trimmed;
}

export function sourcesCiteUtilityBill(sources: string[]): boolean {
  return sources.some(source => /\butility\s+bill\b/i.test(source));
}

function parseStringList(raw: unknown, fieldName: string): string[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) {
    throw new TariffValidationError(`${fieldName} must be an array of strings.`);
  }
  if (raw.length > MAX_NOTES_OR_SOURCES) {
    throw new TariffValidationError(`${fieldName} can contain at most ${MAX_NOTES_OR_SOURCES} items.`);
  }
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') {
      throw new TariffValidationError(`Each item in ${fieldName} must be a string.`);
    }
    const clean = item.trim();
    if (!clean) continue;
    if (clean.length > MAX_NOTE_LENGTH) {
      throw new TariffValidationError(`Each item in ${fieldName} must be at most ${MAX_NOTE_LENGTH} characters.`);
    }
    out.push(clean);
  }
  return out;
}

function parseScopePeriods(
  rawList: unknown,
  scopeLabel: string,
  todaySiteLocal: string
): TariffPlanWriteInput[] {
  if (!Array.isArray(rawList)) {
    throw new TariffValidationError(`${scopeLabel} must be an array of rate plan periods.`);
  }
  if (rawList.length > MAX_PERIODS_PER_SCOPE) {
    throw new TariffValidationError(`${scopeLabel} can contain at most ${MAX_PERIODS_PER_SCOPE} periods.`);
  }

  const validated: TariffPlanWriteInput[] = rawList.map((item, idx) => {
    if (!isPlainObject(item)) {
      throw new TariffValidationError(`${scopeLabel}[${idx}] must be an object.`);
    }
    if (!('effectiveFrom' in item) || typeof item.effectiveFrom !== 'string') {
      throw new TariffValidationError(`${scopeLabel}[${idx}] is missing a valid effectiveFrom date (YYYY-MM-DD).`);
    }
    if (!('effectiveTo' in item) || (item.effectiveTo !== null && typeof item.effectiveTo !== 'string')) {
      throw new TariffValidationError(`${scopeLabel}[${idx}] must specify effectiveTo as YYYY-MM-DD or null.`);
    }
    if (!Array.isArray(item.seasons)) {
      throw new TariffValidationError(`${scopeLabel}[${idx}] must include 1–6 seasons.`);
    }
    return validateTariffPlanInput(
      {
        name: typeof item.name === 'string' ? item.name : '',
        effectiveFrom: item.effectiveFrom.trim(),
        effectiveTo: item.effectiveTo === null ? null : item.effectiveTo.trim(),
        seasons: item.seasons as TariffSeasonInput[],
      },
      todaySiteLocal,
      { allowMinuteResolution: true }
    );
  });

  const sorted = [...validated].sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom));
  for (let i = 1; i < sorted.length; i++) {
    const prev = sorted[i - 1];
    const cur = sorted[i];
    if (prev.effectiveTo === null || prev.effectiveTo >= cur.effectiveFrom) {
      throw new TariffValidationError(
        `${scopeLabel} contains overlapping dates: "${prev.name}" (${prev.effectiveFrom} to ${
          prev.effectiveTo ?? 'ongoing'
        }) overlaps "${cur.name}" (starting ${cur.effectiveFrom}).`
      );
    }
  }

  return sorted;
}

export function parseRatePlanAiHandoffInput(
  rawInput: string,
  todaySiteLocal: string
): ParsedRatePlanAiHandoff {
  const jsonText = extractJsonText(rawInput);
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    throw new TariffValidationError(
      'Could not parse JSON from the pasted text. Make sure the AI assistant returned a valid ```json block.'
    );
  }

  if (!isPlainObject(parsed)) {
    throw new TariffValidationError('The AI handoff payload must be a JSON object.');
  }
  if (parsed.schema !== AI_HANDOFF_SCHEMA && parsed.schema !== LEGACY_AI_HANDOFF_SCHEMA) {
    throw new TariffValidationError(
      `Unsupported or missing schema (expected "${AI_HANDOFF_SCHEMA}").`
    );
  }

  const notes = parseStringList(parsed.notes, 'notes');
  const sources = parseStringList(parsed.sources, 'sources');
  const actualPeriods = parseScopePeriods(parsed.actualPeriods ?? [], 'actualPeriods', todaySiteLocal);
  const referencePeriods = parseScopePeriods(parsed.referencePeriods ?? [], 'referencePeriods', todaySiteLocal);

  if (actualPeriods.length === 0 && referencePeriods.length === 0) {
    throw new TariffValidationError(
      'The imported JSON must include at least one rate plan in actualPeriods or referencePeriods.'
    );
  }

  return {
    schema: AI_HANDOFF_SCHEMA,
    notes,
    sources,
    actualPeriods,
    referencePeriods,
  };
}

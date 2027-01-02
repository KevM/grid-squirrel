import { RATE_PLAN_HISTORY_START } from '../domain/period-dates';
import type {
  SiteTariffsTimelineResponse,
  TariffPeriodDTO,
  TariffSeasonInput,
  TimePeriodWindowInput,
} from '@/features/rate-plans/contracts/tariff-contract';
import {
  AI_HANDOFF_SCHEMA,
  MAX_PERIODS_PER_SCOPE,
  MAX_NOTES_OR_SOURCES,
  type RatePlanAiHandoffPayload,
} from '../contracts/ai-handoff';
import { TOU_PERIOD_LABELS } from '@/lib/format-utils';
import { prepareRatePlanHandoff, isTimeOfUsePeriod } from '../domain/tariff-ai-handoff';

function formatSourceLabel(period: TariffPeriodDTO): string {
  if (period.candidateKind === 'ai_handoff') {
    return 'Imported with AI assistant';
  }
  switch (period.source) {
    case 'tesla':
      return 'From Tesla';
    case 'estimated':
      return 'From public utility rates (OpenEI Utility Rate Database)';
    case 'manual':
      return 'Entered by you';
  }
}

function formatChoiceKindLabel(period: TariffPeriodDTO): string {
  if (period.choiceKind === 'owner' || period.source === 'manual' || period.updatedBy !== null) {
    return 'Chosen by homeowner';
  }
  return 'Automatic';
}

function formatStartSourceLabel(period: TariffPeriodDTO): string {
  switch (period.startSource) {
    case 'urdb':
      return 'Public rate revision start date';
    case 'tesla_first_seen':
      return 'Tesla first seen date';
    case 'assumed_jan_1':
      return 'Assumed Jan 1 start date';
    case 'history_start':
      return 'Site history start date';
    default:
      return 'Explicitly set';
  }
}

function formatVerificationLabel(period: TariffPeriodDTO): string {
  if (!period.verification) return 'Not yet verified against a utility bill';
  return `Verified against utility bill on ${period.verification.verifiedAt.slice(0, 10)}`;
}

function formatClock(hour: number, minute: number): string {
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}

function formatWindowTime(w: TimePeriodWindowInput): string {
  if (w.fromHour === 0 && w.fromMinute === 0 && w.toHour === 24 && w.toMinute === 0) {
    return '00:00–24:00 (All day)';
  }
  return `${formatClock(w.fromHour, w.fromMinute)}–${formatClock(w.toHour, w.toMinute)}`;
}

function formatMonthRange(season: TariffSeasonInput): string {
  const fromPart = season.fromDay ? `Month ${season.fromMonth} Day ${season.fromDay}` : `Month ${season.fromMonth}`;
  const toPart = season.toDay ? `Month ${season.toMonth} Day ${season.toDay}` : `Month ${season.toMonth}`;
  return `${fromPart} to ${toPart}`;
}

function renderPeriodMarkdown(period: TariffPeriodDTO, currency: string): string {
  const rangeLabel = `${period.effectiveFrom} to ${period.effectiveTo ?? 'Present (ongoing)'}`;
  const activeTag = period.isCurrentToday ? ' · Active today' : '';
  const lines: string[] = [
    `#### ${period.name} (Version ${period.version}${activeTag})`,
    `- **Effective Dates**: ${rangeLabel}`,
    `- **Source**: ${formatSourceLabel(period)}`,
    `- **Selection**: ${formatChoiceKindLabel(period)}`,
    `- **Start Date Provenance**: ${formatStartSourceLabel(period)}`,
    ...(period.urdbLabel ? [`- **OpenEI URDB Label**: \`${period.urdbLabel}\``] : []),
    `- **Verification**: ${formatVerificationLabel(period)}`,
    `- **Schedule Kind**: ${isTimeOfUsePeriod(period) ? 'Time of Use' : 'Fixed / Flat'}`,
    '',
  ];

  for (const season of period.seasons) {
    lines.push(`**Season: ${season.name}** (${formatMonthRange(season)})`);
    lines.push('');
    lines.push(`| Days | Rate Period | Time Window | Grid Buy Rate (${currency}/kWh) | Export Sell Rate (${currency}/kWh) |`);
    lines.push('| --- | --- | --- | --- | --- |');
    for (const w of season.weekdayPeriods) {
      lines.push(`| Mon – Fri | ${TOU_PERIOD_LABELS[w.touName]} (${w.touName}) | ${formatWindowTime(w)} | ${w.buyRate} | ${w.sellRate} |`);
    }
    for (const w of season.weekendPeriods) {
      lines.push(`| Sat – Sun & Holidays | ${TOU_PERIOD_LABELS[w.touName]} (${w.touName}) | ${formatWindowTime(w)} | ${w.buyRate} | ${w.sellRate} |`);
    }
    lines.push('');
  }

  return lines.join('\n');
}

export function buildRatePlanAiHandoffMarkdown(
  timeline: SiteTariffsTimelineResponse,
  exportedDate?: string,
  schema: RatePlanAiHandoffPayload['schema'] = AI_HANDOFF_SCHEMA
): string {
  const { payload, hasTouActual, actualGaps, actualSortedDesc, referenceSortedDesc } =
    prepareRatePlanHandoff(timeline, exportedDate, schema);
  const { exportedAt, utilityName, countryCode, historyStart, currency } = payload;

  const lines: string[] = [
    '# Grid Squirrel Rate Plan Cross-Check for Your AI Assistant',
    '',
    '## Instructions for the AI Assistant',
    '',
    'You are helping a homeowner verify and update their electric utility rate plans in **Grid Squirrel** (a Tesla Powerwall energy monitoring and savings app).',
    '',
    'Grid Squirrel tracks two rate plan timelines for this site:',
    '1. **Your rate plan (`actualPeriods`)**: The utility rate plans actually used to bill the home from the system installation date (`historyStart`) to the present.',
    '2. **Fixed comparison plan (`referencePeriods`)**: The utility’s standard flat/fixed residential rate plan over the same dates, used as a baseline to calculate Time of Use and solar/battery savings.',
    '',
    '### Your Steps',
    '1. **Check official utility tariff sheets**: Search published rate schedules for the utility listed below. Verify plan names, effective dates, seasonal month boundaries, weekday and weekend rate periods, all-in per-kWh grid buy rates (`buyRate`), and solar export credit rates (`sellRate`).',
    '2. **Ask for a utility bill if online searches are incomplete or ambiguous**: If published tariff sheets are unavailable, omit delivery/regulatory/fuel riders, or leave the homeowner’s exact rate schedule or effective date unclear, **ask the user to upload or paste a recent utility bill** (or a summer and a winter bill for seasonal plans). Extract the all-in per-kWh rates and billing dates from their bill.',
    '   - *Privacy rule*: If the user provides a utility bill, ignore and never output account numbers, meter numbers, customer names, or service addresses.',
    '3. **Fill uncovered historical gaps**: If any date gaps are listed below between `historyStart` and `exportedAt`, ask the user whether an existing plan or a prior rate schedule covered those dates.',
    hasTouActual
      ? '4. **Include the Fixed comparison plan (`referencePeriods`)**: Because the homeowner has a Time of Use rate plan, verify or populate `referencePeriods` with the utility’s standard fixed/flat residential rate plan covering the same dates (use a single all-day `OFF_PEAK` window `0:00`–`24:00` per season; if the flat plan is tiered, blend the baseline tiers for a typical household and note the assumption in `notes`).'
      : '4. **Fixed comparison plan (`referencePeriods`)**: If the homeowner is on or switches to a Time of Use plan, also populate `referencePeriods` with the utility’s standard fixed/flat residential rate plan for savings analysis.',
    '5. **Record sources and notes**: List official tariff sheet URLs or `"User-provided utility bill (YYYY-MM)"` in `sources`, and explain any rider inclusions or tier blending in `notes`.',
    `6. **Return the updated JSON**: Output a single fenced \`\`\`json code block matching the exact \`${schema}\` schema below so the user can paste your reply back into Grid Squirrel.`,
    '',
    '---',
    '',
    '## Site Context & Rate Metadata',
    '',
    `- **Utility**: ${utilityName ?? 'Unknown (ask the homeowner for their electric utility)'}`,
    `- **Country**: ${countryCode ?? 'Unconfirmed'}`,
    `- **Timezone**: ${timeline.timezone}`,
    `- **Currency**: ${currency}`,
    `- **History Start Date (System Installed)**: ${historyStart}`,
    `- **Exported Date**: ${exportedAt}`,
    '- **Holiday Schedule Rule**: Observed holidays use the weekend schedule (`weekendPeriods`).',
  ];

  if (timeline.teslaSync.latestTariffName) {
    const syncDate = timeline.teslaSync.latestUpdatedAt
      ? timeline.teslaSync.latestUpdatedAt.slice(0, 10)
      : 'unknown date';
    lines.push(
      `- **Latest Plan Read from Tesla**: "${timeline.teslaSync.latestTariffName}" (last synced ${syncDate}${
        timeline.teslaSync.differsFromActiveManual ? ' · differs from the active plan in Grid Squirrel' : ''
      })`
    );
  }

  if (timeline.estimates) {
    if (timeline.estimates.teslaPlanOutOfDate && timeline.estimates.newerPlanName) {
      lines.push(
        `- **Public Rate Database Hint**: OpenEI lists a newer revision "${timeline.estimates.newerPlanName}" starting ${
          timeline.estimates.newerPlanStart ?? 'recently'
        }. Verify whether this revision applies.`
      );
    }
    if (timeline.estimates.newestRevisionStart) {
      lines.push(
        `- **Newest Public Revision on Record**: ${timeline.estimates.newestRevisionStart}${
          timeline.estimates.mayBeOutdated ? ' (may be outdated — check utility for newer filings)' : ''
        }`
      );
    }
    if (timeline.estimates.historyGuide) {
      lines.push(
        `- **Unconfirmed Historical Window**: ${timeline.estimates.historyGuide.historyStart} to ${
          timeline.estimates.historyGuide.fillThrough ?? exportedAt
        } (${timeline.estimates.historyGuide.unconfirmedDays} days unconfirmed)`
      );
    }
  }

  lines.push('', '---', '', '## 1. Your Rate Plan (`actualPeriods`)', '');

  if (actualSortedDesc.length === 0) {
    lines.push('No rate plans are currently saved in Grid Squirrel.', '');
  } else {
    for (const period of actualSortedDesc) {
      lines.push(renderPeriodMarkdown(period, currency));
    }
  }

  if (actualGaps.length > 0) {
    lines.push('### Uncovered Date Gaps in Your Rate Plan');
    for (const gap of actualGaps) {
      lines.push(`- **Gap**: ${gap.from} to ${gap.to} (no rate plan assigned for these dates)`);
    }
    lines.push('');
  }

  lines.push('---', '', '## 2. Fixed Comparison Plan (`referencePeriods`)', '');

  if (referenceSortedDesc.length === 0) {
    lines.push(
      hasTouActual
        ? 'No Fixed comparison plan is currently configured. Because Your rate plan uses Time of Use rates, populate `referencePeriods` with the utility’s standard fixed/flat residential rate plan so Grid Squirrel can calculate Time of Use savings.'
        : 'No Fixed comparison plan is currently configured.',
      ''
    );
  } else {
    for (const period of referenceSortedDesc) {
      lines.push(renderPeriodMarkdown(period, currency));
    }
  }

  lines.push(
    '---',
    '',
    `## Re-Import Schema Rules (\`${schema}\`)`,
    '',
    'When returning corrections, output a single ```json code block adhering to these validation rules:',
    `- \`schema\`: Must be \`"${schema}"\`.`,
    `- Include at least one period overall and up to ${MAX_PERIODS_PER_SCOPE} periods each in actualPeriods and referencePeriods. Dates within each array must not overlap.`,
    '- `name`: 1–64 characters.',
    `- \`effectiveFrom\`: \`YYYY-MM-DD\` between \`${RATE_PLAN_HISTORY_START}\` and 1 year after \`${exportedAt}\`.`,
    '- `effectiveTo`: `YYYY-MM-DD` (on or after `effectiveFrom`) or `null` if the plan is currently ongoing.',
    '- `seasons`: 1–6 seasons per plan. `fromMonth` and `toMonth` are integers `1`..`12` (wrapping across year-end like `fromMonth: 10, toMonth: 5` is supported). All 12 months (`1`..`12`) must be covered across the plan’s seasons without gaps or overlaps.',
    '- `weekdayPeriods` (Mon–Fri) and `weekendPeriods` (Sat–Sun & observed holidays): 1–48 time windows each. Must cover all 24 hours (`0:00` to `24:00`) without gaps or overlaps.',
    '- `fromHour` (`0`..`23`), `toHour` (`0`..`24`), `fromMinute` and `toMinute` (`0` through `59`). Preserve exact minute boundaries. Only `24:00` may use hour `24`. A single all-day window is `fromHour: 0, fromMinute: 0, toHour: 24, toMinute: 0`.',
    '- `touName`: Must be one of `"ON_PEAK"`, `"PARTIAL_PEAK"`, `"OFF_PEAK"`, or `"SUPER_OFF_PEAK"`.',
    `- \`buyRate\` (all-in grid rate in ${currency}/kWh) and \`sellRate\` (export credit rate in ${currency}/kWh): Numbers between \`0\` and \`10\` with at most 5 decimal places.`,
    `- Include up to ${MAX_NOTES_OR_SOURCES} short strings in the notes array explaining assumptions or bill rider inclusions.`,
    `- Include up to ${MAX_NOTES_OR_SOURCES} URLs or bill citations in the sources array.`,
    '',
    '## Current Rate Plans JSON',
    '',
    '```json',
    JSON.stringify(payload, null, 2),
    '```',
    ''
  );

  return lines.join('\n');
}

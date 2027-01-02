import { formatSmartShiftCurrency } from '@/features/load-planning/presentation/currency';
import type { SiteLoadProfile } from '@/features/load-planning/domain/jobs';
import type { SmartShiftViewModel } from '../view-model';
import type { SmartShiftComparisonDTO, SmartShiftEvaluationDTO } from '@/features/load-planning/contracts';
import {
  type SmartShiftChoiceID,
  type SmartShiftChoice,
  type BetterJobHint,
  type SmartShiftScreenPresentation,
  SMART_SHIFT_COPY,
} from './presentation-model';
import {
  formatShortDate,
  formatWhen,
  capitalized,
  gerund,
  resolveActionVerb,
  getBlockedMessage,
} from './labels';
import { buildCostBreakdowns } from './cost-breakdown';
import { summarizeDraws, computeDraws, runKwh, periodIndex } from './period-usage';
import { buildRateBars } from './rate-bars';
import { explainRecommendation, SAFETY_SHORTFALL_KWH } from './recommendation-explanation';

function computeClaimsSaving(comparison: SmartShiftComparisonDTO, minorUnit: number): boolean {
    const isNow = comparison.recommendedStart <= comparison.horizonStart;
    if (isNow) return false;
    switch (comparison.safety.kind) {
        case 'nowSafe':
            return true;
        case 'nowUnsafe':
            return comparison.costNow - comparison.recommendedCost > minorUnit;
        case 'noSafeStart':
            return false;
    }
}

export function buildBetterJobHint(
    selectedId: string,
    jobs: SiteLoadProfile[],
    evaluations: SmartShiftEvaluationDTO[],
    minorUnit: number,
    currencyCode: string,
): BetterJobHint | null {
    const savingsById = new Map<string, number>();
    for (const evaluation of evaluations) {
        if (evaluation.comparison && computeClaimsSaving(evaluation.comparison, minorUnit)) {
            savingsById.set(evaluation.profileId, evaluation.comparison.savings);
        } else {
            savingsById.set(evaluation.profileId, 0);
        }
    }

    const selectedSavings = savingsById.get(selectedId) ?? 0;
    let bestJob: SiteLoadProfile | null = null;
    let bestSavings = -Infinity;

    for (const job of jobs) {
        if (job.id === selectedId) continue;
        const savings = savingsById.get(job.id) ?? 0;
        if (Number.isFinite(savings) && savings > bestSavings) {
            bestSavings = savings;
            bestJob = job;
        }
    }

    if (!bestJob || bestSavings <= minorUnit || bestSavings - selectedSavings <= minorUnit) {
        return null;
    }
    return {
        id: bestJob.id,
        text: `${bestJob.name}: save about ${formatSmartShiftCurrency(bestSavings, currencyCode)} by waiting`,
    };
}

export function buildSmartShiftPresentation(
    model: SmartShiftViewModel,
    options?: { jobId?: string },
): SmartShiftScreenPresentation {
    if (model.state === 'no-jobs' || model.jobs.length === 0) {
        return { kind: 'no-jobs' };
    }

    const job =
        (options?.jobId ? model.jobs.find(j => j.id === options.jobId) : undefined) ??
        (model.selectedJobId ? model.jobs.find(j => j.id === model.selectedJobId) : undefined) ??
        model.jobs[0];

    if (model.state === 'unavailable' || !model.timing) {
        const message =
            getBlockedMessage(model.unavailableReason, job, model.nowSec, model.billingCycleEndSec) ??
            SMART_SHIFT_COPY.cannotCompareMessage;
        return { kind: 'blocked', message };
    }

    const evaluation = model.evaluations.find(e => e.profileId === job.id);
    if (!evaluation) {
        return { kind: 'blocked', message: SMART_SHIFT_COPY.cannotCompareMessage };
    }

    const blocked = getBlockedMessage(
        evaluation.unavailableReason,
        job,
        model.nowSec,
        model.billingCycleEndSec,
    );
    if (blocked) {
        return { kind: 'blocked', message: blocked };
    }

    const comparison = evaluation.comparison;
    if (!comparison) {
        return { kind: 'blocked', message: SMART_SHIFT_COPY.cannotCompareMessage };
    }

    const { nowSec, billingCycleEndSec, currencyCode, minorUnit } = model;
    const timeZone = model.site.timezone;
    const isNow = comparison.recommendedStart <= comparison.horizonStart;
    const claimsSaving = computeClaimsSaving(comparison, minorUnit);
    const verb = resolveActionVerb(job);
    const nowLabel = `${verb} now`;

    const money = (amount: number) => formatSmartShiftCurrency(amount, currencyCode);
    const rates = periodIndex(model.timing, comparison.lanes, currencyCode);
    const { timing, lanes, nameOf } = rates;
    const projectionEndDate = formatShortDate(comparison.projectionEnd, timeZone);
    const recommendedWhen = isNow ? 'now' : formatWhen(comparison.recommendedStart, nowSec, timeZone);

    const runDuration = comparison.recommendedEnd - comparison.recommendedStart;
    const nowDraws = computeDraws(
        nowSec,
        nowSec + runDuration,
        job,
        timing,
        lanes,
        lane => lane.projectedAfterStartNowKwh,
    );
    const laterDraws = computeDraws(
        comparison.recommendedStart,
        comparison.recommendedEnd,
        job,
        timing,
        lanes,
        lane => lane.projectedAfterRecommendedKwh,
    );

    const title = `${job.name} ${recommendedWhen}`;

    let subtitle: string;
    if (claimsSaving) {
        subtitle = `About ${money(comparison.savings)} cheaper than now`;
    } else if (comparison.safety.kind === 'nowSafe') {
        subtitle = 'No cheaper time today';
    } else if (comparison.safety.kind === 'nowUnsafe') {
        const more = Math.max(0, comparison.recommendedCost - comparison.costNow);
        subtitle = `About ${money(more)} more than now, but it won't leave ${nameOf(comparison.safety.periodKey)} short`;
    } else {
        subtitle = `The least risky time, but a cloudy week could still leave ${nameOf(comparison.safety.periodKey)} short`;
    }

    const captionFor = (id: SmartShiftChoiceID): string => {
        const shares = comparison.lanes
            .map(lane => ({ name: nameOf(lane.periodKey), kwh: runKwh(lane, id) }))
            .filter(s => s.kwh > 0)
            .sort((a, b) => b.kwh - a.kwh);
        const total = shares.reduce((acc, s) => acc + s.kwh, 0);
        if (shares.length === 0 || total <= 0) return '';
        const first = shares[0];
        if (first.kwh / total >= 0.95) return `All ${first.name}`;
        if (first.kwh / total > 0.5) return `Mostly ${first.name}`;
        if (shares.length === 1) return `All ${first.name}`;
        return `${first.name} and ${shares[1].name}`;
    };

    const nowChoice: SmartShiftChoice = {
        id: 'now',
        label: 'Now',
        price: money(comparison.costNow),
        caption: captionFor('now'),
    };
    const choices: SmartShiftChoice[] = isNow
        ? [nowChoice]
        : [
              {
                  id: 'recommended',
                  label: capitalized(recommendedWhen),
                  price: money(comparison.recommendedCost),
                  caption: captionFor('recommended'),
              },
              nowChoice,
          ];

    const now = summarizeDraws(nowDraws);
    const later = summarizeDraws(laterDraws);
    const why = explainRecommendation({
        comparison, rates, now, later, isNow, nowSec, timeZone, projectionEndDate, recommendedWhen,
    });

    const { rateBars, slot } = buildRateBars({
        comparison, now, later, claimsSaving, recommendedWhen, currencyCode, rates,
    });

    const costBreakdowns = buildCostBreakdowns({
        comparison, rates, nowDraws, laterDraws, projectionEndDate, billingCycleEndSec,
        nowLabel, recommendedLabel: `${verb} ${recommendedWhen}`, money, isNow,
    });

    let ruledOutNote: string | null = null;
    if (comparison.ruledOut) {
        const ruledTime =
            comparison.ruledOut.start <= comparison.horizonStart
                ? 'now'
                : formatWhen(comparison.ruledOut.start, nowSec, timeZone);
        ruledOutNote = `${gerund(verb)} ${ruledTime} would be cheaper if the sun holds, but a cloudy week could leave ${nameOf(comparison.ruledOut.periodKey)} more than ${SAFETY_SHORTFALL_KWH} kWh short by ${formatShortDate(comparison.safetyEnd, timeZone)}, so it isn't suggested.`;
    }

    const notes: string[] = [];
    if (evaluation.projection !== 'forecast') {
        notes.push(
            comparison.usesHistory ? SMART_SHIFT_COPY.noForecastHistoryNote : SMART_SHIFT_COPY.noForecastNote,
        );
    }
    if (comparison.hasUnobservedBalance) {
        notes.push(SMART_SHIFT_COPY.unobservedBalanceNote);
    }

    const betterJobHint = buildBetterJobHint(job.id, model.jobs, model.evaluations, minorUnit, currencyCode);

    return {
        kind: 'verdict',
        verdict: {
            title,
            subtitle,
            isNow,
            claimsSaving,
            choices,
            chartTitle: 'Distance to net zero',
            chartSubtitle: `kWh owed or banked by ${projectionEndDate}`,
            rateBars,
            slot,
            why,
            notes,
            ruledOutNote,
            costBreakdowns,
            periodRows: rates.rows,
            assumptions: comparison.assumptions,
            betterJobHint,
            projection: evaluation.projection ?? null,
        },
    };
}

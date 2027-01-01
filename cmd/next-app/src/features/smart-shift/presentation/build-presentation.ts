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
  roundedKwh,
  signedKwh,
  gerund,
  resolveActionVerb,
  getBlockedMessage,
} from './labels';
import { buildCostBreakdowns } from './cost-breakdown';
import { type Draw, computeDraws, runKwh, periodIndex } from './period-usage';
import { buildRateBars } from './rate-bars';

const SAFETY_SHORTFALL_KWH = 3;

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
    const { timing, lanes, nameOf, rateText } = rates;
    const startKwh = (key: string) => lanes.get(key)?.startKwh ?? null;
    const projectionEndDate = formatShortDate(comparison.projectionEnd, timeZone);
    const recommendedWhen = isNow ? 'now' : formatWhen(comparison.recommendedStart, nowSec, timeZone);

    const bankPhrase = (key: string): string => {
        const kwh = startKwh(key) ?? 0;
        return roundedKwh(kwh) > 0 ? `have ${roundedKwh(kwh)} kWh banked` : 'have no bank';
    };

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

    const nowClause = (draw: Draw, crossesPeriods: boolean): string => {
        const period = nameOf(draw.key);
        if (draw.fromBank >= draw.kwh / 2) {
            return `Starting now uses your ${period} bank, giving up ${rateText(draw.key, true)} in credit.`;
        }
        const bought = draw.fromBank > 0.05 ? 'most of it is bought' : "it's bought";
        return `Starting now runs ${crossesPeriods ? 'into' : 'during'} ${period}, where you ${bankPhrase(draw.key)}, so ${bought} at ${rateText(draw.key, false)}.`;
    };

    const laterClause = (draw: Draw, total: number, timeStr: string): string => {
        const period = nameOf(draw.key);
        const mostly = total > 0 && draw.kwh / total < 0.95 ? 'mostly ' : '';
        if (draw.fromBank < draw.kwh / 2) {
            return `${capitalized(timeStr)} it's ${mostly}bought at the ${period} rate of ${rateText(draw.key, false)}.`;
        }
        const projected =
            draw.fromBank > Math.max(startKwh(draw.key) ?? 0, 0) + 0.5 && draw.bankWithoutRun !== null
                ? `, projected at ${signedKwh(draw.bankWithoutRun)} kWh by ${projectionEndDate}`
                : '';
        return `${capitalized(timeStr)} it ${mostly}uses your ${period} bank${projected}, giving up ${rateText(draw.key, true)} in credit.`;
    };

    let why = '';
    if (isNow) {
        const activeSeg = timing.tariffTimeline.find(s => s.start <= nowSec && nowSec < s.end);
        if (activeSeg) {
            const period = nameOf(activeSeg.periodKey);
            const total = nowDraws.reduce((sum, d) => sum + d.kwh, 0);
            const covered = nowDraws.reduce((sum, d) => sum + d.fromBank, 0);
            if (roundedKwh(covered) <= 0) {
                why = `It's ${period}; this run is bought at the full rate.`;
            } else {
                const share = total <= 0 || covered >= total - 0.05 ? 'all' : covered / total >= 0.5 ? 'most' : 'some';
                const banks = nowDraws.length > 1 ? 'your banks cover' : `your ${period} bank covers`;
                why = `It's ${period}, and ${banks} ${share} of this run.`;
            }
        }
    } else {
        const timeStr = recommendedWhen;
        if (comparison.safety.kind === 'nowUnsafe') {
            const warning = `Starting now would draw on your ${nameOf(comparison.safety.periodKey)} bank, which a cloudy week could leave more than ${SAFETY_SHORTFALL_KWH} kWh short by ${formatShortDate(comparison.safetyEnd, timeZone)}.`;
            const laterMain = [...laterDraws].sort((a, b) => b.kwh - a.kwh)[0];
            why = laterMain
                ? `${warning} ${laterClause(laterMain, laterDraws.reduce((s, d) => s + d.kwh, 0), timeStr)}`
                : warning;
        } else {
            const nowMain = [...nowDraws].sort((a, b) => b.kwh - a.kwh)[0];
            const laterMain = [...laterDraws].sort((a, b) => b.kwh - a.kwh)[0];
            if (nowMain && laterMain && nowMain.key !== laterMain.key) {
                why = `${nowClause(nowMain, nowDraws.length > 1)} ${laterClause(laterMain, laterDraws.reduce((s, d) => s + d.kwh, 0), timeStr)}`;
            } else if (nowMain && laterMain) {
                const laterKwhMap = new Map(laterDraws.map(d => [d.key, d.kwh]));
                const heavier = nowDraws
                    .map(d => ({ key: d.key, extra: d.kwh - (laterKwhMap.get(d.key) ?? 0) }))
                    .filter(d => d.extra > 0.000_001)
                    .sort((a, b) => b.extra - a.extra)[0];
                if (heavier) {
                    why = `Starting now puts more of it in ${nameOf(heavier.key)}, where you ${bankPhrase(heavier.key)}. Run ${timeStr} so less of it lands there.`;
                } else {
                    why = `Starting ${timeStr} costs less than starting now.`;
                }
            } else {
                why = `Starting ${timeStr} costs less than starting now.`;
            }
        }
    }

    const { rateBars, slot } = buildRateBars({
        comparison, nowDraws, laterDraws, claimsSaving, recommendedWhen, currencyCode, rates,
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

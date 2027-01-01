import { formatSmartShiftCurrency } from '@/features/load-planning/presentation/currency';
import type { SmartShiftBalanceLaneDTO, SmartShiftComparisonDTO, SmartShiftLoadTimingDTO } from '@/features/load-planning/contracts';
import {
  type SmartShiftChoiceID,
  type SmartShiftBarState,
  type SmartShiftBar,
  type SmartShiftSlot,
} from './presentation-model';
import { formatWhen, roundedKwh, endLabel, periodTitle } from './labels';
import { type Draw, runKwh, periodRates } from './period-usage';

export function buildRateBars(input: {
    comparison: SmartShiftComparisonDTO;
    timing: SmartShiftLoadTimingDTO;
    nowDraws: Draw[];
    laterDraws: Draw[];
    claimsSaving: boolean;
    nowSec: number;
    timeZone: string;
    currencyCode: string;
    rates: ReturnType<typeof periodRates>;
}) {
    const { comparison, timing, nowDraws, laterDraws, claimsSaving, nowSec, timeZone, currencyCode } = input;
    const { rateValue, rateText } = input.rates;
    const isNow = comparison.recommendedStart <= comparison.horizonStart;
    const money = (amount: number) => formatSmartShiftCurrency(amount, currencyCode);
    const nameOf = (key: string) => periodTitle(key, timing);
    const costPerKwh = (draw: Draw): number => {
        if (draw.kwh <= 0) return 0;
        const sell = rateValue(draw.key, true) ?? 0;
        const buy = rateValue(draw.key, false) ?? 0;
        return (draw.fromBank * sell + (draw.kwh - draw.fromBank) * buy) / draw.kwh;
    };

    const showsGuidance = claimsSaving || (isNow && comparison.safety.kind === 'nowSafe');
    let checkKey: string | null = null;
    if (showsGuidance) {
        const activeDraws = isNow ? nowDraws : laterDraws;
        const largest = [...activeDraws].sort((a, b) => b.kwh - a.kwh)[0];
        if (largest) {
            const isUniqLowestCost = activeDraws.every(
                d => d.key === largest.key || costPerKwh(d) > costPerKwh(largest) + 0.000_001,
            );
            const isUniqLowestBuy = activeDraws.every(
                d =>
                    d.key === largest.key ||
                    (rateValue(d.key, false) ?? 0) > (rateValue(largest.key, false) ?? 0) + 0.000_001,
            );
            const hasHigherBuy = timing.pricingPeriods.some(
                p => p.buyRate > (rateValue(largest.key, false) ?? 0),
            );
            if ((isUniqLowestCost || isUniqLowestBuy) && hasHigherBuy) {
                checkKey = largest.key;
            }
        }
    }

    let warningKey: string | null = null;
    if (showsGuidance && !isNow && nowDraws.length > 0) {
        const highest = [...nowDraws].sort((a, b) => costPerKwh(b) - costPerKwh(a))[0];
        const tieCount = nowDraws.filter(
            d => Math.abs(costPerKwh(d) - costPerKwh(highest)) < 0.000_001,
        ).length;
        const laterTotal = laterDraws.reduce((s, d) => s + d.kwh, 0);
        if (tieCount === 1 && laterTotal > 0) {
            const laterAvg = laterDraws.reduce((s, d) => s + costPerKwh(d) * d.kwh, 0) / laterTotal;
            if (costPerKwh(highest) > laterAvg) {
                warningKey = highest.key;
            }
        }
    }

    const barExplanation = (
        lane: SmartShiftBalanceLaneDTO,
        id: SmartShiftChoiceID,
        energy: number,
        totalText: string,
    ): string => {
        const period = nameOf(lane.periodKey);
        if (energy <= 0) return `${period}: ${totalText}. This job adds nothing here.`;
        const without = endLabel(lane.projectedKwh);
        const opening = `${period}: ${without} without this job, ${totalText} with it.`;
        const draws = id === 'now' ? nowDraws : laterDraws;
        const draw = draws.find(d => d.key === lane.periodKey);
        if (!draw) return opening;
        const usesBank = draw.fromBank >= 0.05;
        const buys = draw.kwh - draw.fromBank >= 0.05;
        if (usesBank && buys) {
            return `${opening} It uses the bank, then buys the rest at ${rateText(draw.key, false)}.`;
        }
        if (usesBank) {
            return `${opening} It uses the bank, which costs only the ${rateText(draw.key, true)} credit.`;
        }
        return `${opening} It's bought at ${rateText(draw.key, false)}.`;
    };

    const lowestBuy = timing.pricingPeriods.reduce((min, p) => Math.min(min, p.buyRate), Infinity);
    const highestBuy = timing.pricingPeriods.reduce((max, p) => Math.max(max, p.buyRate), -Infinity);

    const rateBars: SmartShiftBar[] = comparison.lanes
        .map((lane, offset) => {
            const buyRate = rateValue(lane.periodKey, false) ?? 0;
            const state = (id: SmartShiftChoiceID): SmartShiftBarState => {
                const energy = runKwh(lane, id);
                const rounded = roundedKwh(energy);
                const end = id === 'now' ? lane.projectedAfterStartNowKwh : lane.projectedAfterRecommendedKwh;
                const total = endLabel(end);
                return {
                    runKwh: energy,
                    totalPosition: -end,
                    runLabel: rounded > 0 ? `+${rounded}` : null,
                    total,
                    explanation: barExplanation(lane, id, rounded, total),
                };
            };

            const bar: SmartShiftBar = {
                periodKey: lane.periodKey,
                name: nameOf(lane.periodKey),
                rate: rateText(lane.periodKey, false),
                buyRate,
                baselinePosition: -lane.projectedKwh,
                recommended: state('recommended'),
                now: state('now'),
            };

            if (bar.periodKey === checkKey) {
                const cheapest = isNow ? bar.now : bar.recommended;
                cheapest.badge = 'cheapest';
                cheapest.badgeLabel = bar.buyRate === lowestBuy ? 'Least expensive' : undefined;
            }
            if (bar.periodKey === warningKey) {
                bar.now.badge = 'priciest';
                bar.now.badgeLabel = bar.buyRate === highestBuy ? 'Most expensive' : undefined;
            }

            return { offset, bar };
        })
        .sort((a, b) => (a.bar.buyRate === b.bar.buyRate ? a.offset - b.offset : b.bar.buyRate - a.bar.buyRate))
        .map(item => item.bar);

    let slot: SmartShiftSlot | null = null;
    if (claimsSaving && !isNow) {
        const candidates = rateBars.filter(bar => bar.recommended.runKwh - bar.now.runKwh > 0.05);
        candidates.sort((a, b) => {
            const gainA = a.recommended.runKwh - a.now.runKwh;
            const gainB = b.recommended.runKwh - b.now.runKwh;
            if (Math.abs(gainA - gainB) > 0.000_001) return gainB - gainA;
            const drawA = laterDraws.find(d => d.key === a.periodKey);
            const drawB = laterDraws.find(d => d.key === b.periodKey);
            const costA = drawA ? costPerKwh(drawA) : Infinity;
            const costB = drawB ? costPerKwh(drawB) : Infinity;
            return costA - costB;
        });
        const best = candidates[0];
        if (best) {
            const amount = money(comparison.savings);
            slot = {
                periodKey: best.periodKey,
                extraKwh: best.recommended.runKwh - best.now.runKwh,
                label: `Save ${amount}`,
                accessibilityLabel: `Save about ${amount} by starting ${formatWhen(comparison.recommendedStart, nowSec, timeZone)}`,
            };
        }
    }

    return { rateBars, slot };
}

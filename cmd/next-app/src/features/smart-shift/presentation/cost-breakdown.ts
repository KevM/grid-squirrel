import type { SmartShiftComparisonDTO } from '@/features/load-planning/contracts';
import type { SmartShiftCostBreakdown, SmartShiftCostLine } from './presentation-model';
import type { Draw, periodIndex } from './period-usage';
import { signedKwh } from './labels';

export function buildCostBreakdowns(input: {
    comparison: SmartShiftComparisonDTO;
    rates: ReturnType<typeof periodIndex>;
    nowDraws: Draw[];
    laterDraws: Draw[];
    projectionEndDate: string;
    billingCycleEndSec: number;
    nowLabel: string;
    recommendedLabel: string;
    money: (amount: number) => string;
    isNow: boolean;
}) {
    const { comparison, rates, nowDraws, laterDraws, projectionEndDate, billingCycleEndSec,
        nowLabel, recommendedLabel, money, isNow } = input;
    const { nameOf, rateText, rateValue } = rates;
    const projectionEndPhrase = comparison.projectionEndsAtRateChange
        ? `by ${projectionEndDate}, when rates or plans change,`
        : comparison.projectionEnd === billingCycleEndSec
          ? `by ${projectionEndDate} (bill date),`
          : `by ${projectionEndDate},`;

    const makeBreakdown = (breakdownTitle: string, totalCost: number, draws: Draw[]): SmartShiftCostBreakdown => {
        const lines: SmartShiftCostLine[] = [];
        const breakdownNotes: string[] = [];
        for (const draw of draws) {
            const period = nameOf(draw.key);
            const bought = draw.kwh - draw.fromBank;
            if (draw.fromBank >= 0.05) {
                lines.push({
                    period,
                    detail: `${draw.fromBank.toFixed(1)} kWh from your bank × ${rateText(draw.key, true)} credit`,
                    amount: money(draw.fromBank * (rateValue(draw.key, true) ?? 0)),
                });
                if (draw.bankWithoutRun !== null) {
                    const today = rates.lanes.get(draw.key)?.startKwh ?? 0;
                    breakdownNotes.push(
                        `${period} bank is ${signedKwh(today)} now, projecting ${signedKwh(draw.bankWithoutRun)} ${projectionEndPhrase} ${signedKwh(draw.bankWithoutRun - draw.kwh)} after this charge.`,
                    );
                }
            }
            if (bought >= 0.05) {
                lines.push({
                    period,
                    detail: `${bought.toFixed(1)} kWh bought × ${rateText(draw.key, false)}`,
                    amount: money(bought * (rateValue(draw.key, false) ?? 0)),
                });
            }
        }
        return {
            title: breakdownTitle,
            total: money(totalCost),
            lines,
            notes: breakdownNotes,
        };
    };

    const startNowBreakdown = makeBreakdown(nowLabel, comparison.costNow, nowDraws);
    return isNow
        ? [startNowBreakdown]
        : [
              makeBreakdown(recommendedLabel, comparison.recommendedCost, laterDraws),
              startNowBreakdown,
          ];
}

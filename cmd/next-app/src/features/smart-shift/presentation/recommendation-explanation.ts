import type { SmartShiftComparisonDTO } from '@/features/load-planning/contracts';
import { capitalized, formatShortDate, roundedKwh, signedKwh } from './labels';
import type { Draw, RunUsage, periodIndex } from './period-usage';

export const SAFETY_SHORTFALL_KWH = 3;

export function explainRecommendation(input: {
    comparison: SmartShiftComparisonDTO;
    rates: ReturnType<typeof periodIndex>;
    now: RunUsage;
    later: RunUsage;
    isNow: boolean;
    nowSec: number;
    timeZone: string;
    projectionEndDate: string;
    recommendedWhen: string;
}): string {
    const { comparison, rates, now, later, isNow, nowSec, timeZone, projectionEndDate, recommendedWhen } = input;
    const { timing, lanes, nameOf, rateText } = rates;
    const startKwh = (key: string) => lanes.get(key)?.startKwh ?? null;
    const bankPhrase = (key: string): string => {
        const kwh = startKwh(key) ?? 0;
        return roundedKwh(kwh) > 0 ? `have ${roundedKwh(kwh)} kWh banked` : 'have no bank';
    };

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

    if (isNow) {
        const active = timing.tariffTimeline.find(s => s.start <= nowSec && nowSec < s.end);
        if (!active) return '';
        const period = nameOf(active.periodKey);
        const { total, covered } = now;
        if (roundedKwh(covered) <= 0) return `It's ${period}; this run is bought at the full rate.`;
        const share = total <= 0 || covered >= total - 0.05 ? 'all' : covered / total >= 0.5 ? 'most' : 'some';
        const banks = now.draws.length > 1 ? 'your banks cover' : `your ${period} bank covers`;
        return `It's ${period}, and ${banks} ${share} of this run.`;
    }

    const laterMain = later.largest;
    if (comparison.safety.kind === 'nowUnsafe') {
        const warning = `Starting now would draw on your ${nameOf(comparison.safety.periodKey)} bank, which a cloudy week could leave more than ${SAFETY_SHORTFALL_KWH} kWh short by ${formatShortDate(comparison.safetyEnd, timeZone)}.`;
        return laterMain ? `${warning} ${laterClause(laterMain, later.total, recommendedWhen)}` : warning;
    }
    const nowMain = now.largest;
    if (nowMain && laterMain) {
        if (nowMain.key !== laterMain.key) {
            return `${nowClause(nowMain, now.draws.length > 1)} ${laterClause(laterMain, later.total, recommendedWhen)}`;
        }
        let heavier: Draw | undefined;
        let largestDifference = 0.000_001;
        for (const draw of now.draws) {
            const difference = draw.kwh - (later.byPeriod.get(draw.key)?.kwh ?? 0);
            if (difference > largestDifference) {
                heavier = draw;
                largestDifference = difference;
            }
        }
        if (heavier) {
            return `Starting now puts more of it in ${nameOf(heavier.key)}, where you ${bankPhrase(heavier.key)}. Run ${recommendedWhen} so less of it lands there.`;
        }
    }
    return `Starting ${recommendedWhen} costs less than starting now.`;
}

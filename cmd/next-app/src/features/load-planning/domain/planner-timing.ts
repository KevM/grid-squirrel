import type { SmartShiftLoadTimingDTO } from '../contracts';
import type { LoadTimingView } from './load-timing';
import type { LoadTimingTimelineSegment } from './load-timing-timeline';

/** Convert billing timestamps to the whole UTC seconds used by both planners. */
export function plannerTiming(
    rawLoadTiming: LoadTimingView & { tariffTimeline?: LoadTimingTimelineSegment[] },
): SmartShiftLoadTimingDTO {
    return {
        hasTariff: rawLoadTiming.hasTariff,
        hasCycleData: rawLoadTiming.hasCycleData,
        activeIsCheapest: rawLoadTiming.activeIsCheapest,
        periods: rawLoadTiming.periods,
        pricingPeriods: rawLoadTiming.pricingPeriods,
        tariffTimeline: (rawLoadTiming.tariffTimeline ?? []).map(segment => ({
            start: Math.floor(Date.parse(segment.start) / 1000),
            end: Math.floor(Date.parse(segment.end) / 1000),
            periodKey: segment.periodKey,
            tariffName: segment.tariffName,
            name: segment.name,
            buyRate: segment.buyRate,
            sellRate: segment.sellRate,
        })),
        nextCheaper: rawLoadTiming.nextCheaper ?? null,
        nextCheaperPhrase: rawLoadTiming.nextCheaperPhrase ?? null,
        nextStartPhraseByKey: rawLoadTiming.nextStartPhraseByKey ?? {},
    };
}

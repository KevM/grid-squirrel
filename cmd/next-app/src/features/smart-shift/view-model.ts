import type { SiteLoadProfile } from '@/features/load-planning/domain/jobs';
import type { SmartShiftEvaluationDTO, SmartShiftLoadTimingDTO, SmartShiftUnavailableReason } from '@/features/load-planning/contracts';

export interface SmartShiftViewModel {
    state: 'ready' | 'no-jobs' | 'unavailable';
    site: {
        id: string;
        name: string;
        timezone: string;
    };
    currencyCode: string;
    nowSec: number;
    billingCycleEndSec: number;
    balanceSourceTimeSec: number | null;
    minorUnit: number;
    jobs: SiteLoadProfile[];
    selectedJobId: string | null;
    timing: SmartShiftLoadTimingDTO | null;
    evaluations: SmartShiftEvaluationDTO[];
    unavailableReason: SmartShiftUnavailableReason | null;
    usesSolar: boolean;
    solarAttribution: { label: string; url: string } | null;
    forecastStatus: 'ready' | 'none' | 'unusable';
    forecastFetchedAtSec: number | null;
    energyDataThrough: string | null;
    calculatedAt: string;
}

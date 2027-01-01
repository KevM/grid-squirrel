interface SavingsFigures {
    costs: {
        recorded: number;
        batteryFixed: number;
        solarAlone: number;
        noSolar: number;
        solarAloneActual: number;
        noSolarActual: number;
    };
    daysWithData: number;
    daysInPeriod: number;
    estimatedDays: number;
    coverageGaps: {
        cause: 'noFixedRatePlan' | 'noRatePlan' | 'noData';
        days: number;
        ranges: { first: string; last: string }[];
        fixedRatePlanStart?: string;
    }[];
}

type BreakEven =
    | { paidOff: { month: number } }
    | { projected: { month: number } }
    | { notWithinHorizon: Record<string, never> }
    | { needsFullYear: { countedDays: number } }
    | { noCost: Record<string, never> };

interface ComponentPayback {
    component: 'solar' | 'powerwall';
    netCost: number;
    paidToDate: number;
    since: string;
    breakEven: BreakEven;
}

export interface SavingsWasmResult {
    cycle: SavingsFigures;
    cycleStart?: number;
    cycleEnd?: number;
    year: SavingsFigures;
    lifetime: SavingsFigures;
    firstStoredDay?: number;
    batteryStartDay?: string;
    payback?: {
        components: ComponentPayback[];
        combined?: ComponentPayback;
        assumptions: {
            rateGrowth: { annualRate: number; isMeasured: boolean; measuredSince?: string };
            solarDecline: number;
            solarDeclineMeasured: boolean;
            batteryFadePerYear?: number;
        };
        coverage: SavingsFigures;
        unrecordedBeforeDay?: string;
    };
}

export interface SolarHealthWeather {
    rainDays: string[];
    snowDays: string[];
}

export interface SolarHealthWasmResult {
    source: 'manual' | 'detected';
    // The app decodes these PWUsageCore models. The web uses the summary below.
    report?: Record<string, unknown>;
    inspection?: Record<string, unknown>;
    score?: {
        scoreVsNew: number;
        comparedMonths: number;
        ratedEfficiency: number;
        bandPercent: number;
        isProvisional: boolean;
        perDirection: { azimuth: number; factor: number }[];
    };
    findings: {
        id: string;
        kind: string;
        title: string;
        detail: string;
        clearDays: number;
        confidence: 'initial' | 'confident';
        meetsMinimumEvidence: boolean;
    }[];
    trend: {
        years: { year: number; factor: number; clearDays: number }[];
        months: { year: number; month: number; factor: number; clearDays: number }[];
        agingPercentPerYear?: number;
        expectedAgingPercentPerYear?: number;
        agingConfidence?: 'initial' | 'confident';
        hasEnoughHistoryForTrend: boolean;
    };
    potentialVsActual?: { day: string; expectedKwh: number; actualKwh: number; isAsNew: boolean };
}

export interface WeatherSnapshot extends SolarHealthWeather {
    location: string;
    from: string;
    through: string;
}

export interface SolarAnalysisSnapshot {
    computedAt: string;
    historyFrom: string | null;
    historyThrough: string | null;
    historyCoverage?: 'complete' | 'loading' | 'reconnect' | 'partial';
    weatherFrom: string | null;
    weatherComplete: boolean | null;
    weatherThrough: string | null;
    currency: string;
    solarHealth: SolarHealthWasmResult | null;
    solarHealthUnavailable: 'no_location' | 'no_layout' | 'no_history' | null;
    savings: SavingsWasmResult | null;
    savingsUnavailable: 'no_history' | 'no_rate_plan' | 'no_fixed_comparison_plan' | 'repricing' | null;
}

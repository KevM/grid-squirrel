export type SmartShiftChoiceID = 'recommended' | 'now';

export interface SmartShiftChoice {
    id: SmartShiftChoiceID;
    label: string;
    price: string;
    caption: string;
}

export type SmartShiftBadge = 'cheapest' | 'priciest';

export interface SmartShiftBarState {
    runKwh: number;
    totalPosition: number;
    runLabel: string | null;
    total: string;
    badge?: SmartShiftBadge;
    badgeLabel?: string;
    explanation: string;
}

export interface SmartShiftBar {
    periodKey: string;
    name: string;
    rate: string;
    buyRate: number;
    baselinePosition: number;
    recommended: SmartShiftBarState;
    now: SmartShiftBarState;
}

export interface SmartShiftSlot {
    periodKey: string;
    extraKwh: number;
    label: string;
    accessibilityLabel: string;
}

export interface SmartShiftPeriodRow {
    name: string;
    buy: string;
    sell: string;
    balance: string;
}

export interface SmartShiftCostLine {
    period: string;
    detail: string;
    amount: string;
}

export interface SmartShiftCostBreakdown {
    title: string;
    total: string;
    lines: SmartShiftCostLine[];
    notes: string[];
}

export interface BetterJobHint {
    id: string;
    text: string;
}

export interface SmartShiftVerdict {
    title: string;
    subtitle: string;
    isNow: boolean;
    claimsSaving: boolean;
    choices: SmartShiftChoice[];
    chartTitle: string;
    chartSubtitle: string;
    rateBars: SmartShiftBar[];
    slot: SmartShiftSlot | null;
    why: string;
    notes: string[];
    ruledOutNote: string | null;
    costBreakdowns: SmartShiftCostBreakdown[];
    periodRows: SmartShiftPeriodRow[];
    assumptions: string[];
    betterJobHint: BetterJobHint | null;
    projection: 'forecast' | 'history' | 'flat' | null;
}

export type SmartShiftScreenPresentation =
    | { kind: 'no-jobs' }
    | { kind: 'blocked'; message: string }
    | { kind: 'verdict'; verdict: SmartShiftVerdict };

export const SMART_SHIFT_COPY = {
    detailsTitle: 'How this is worked out',
    barHint: 'Tap a bar to see what it means.',
    noForecastNote: "Solar forecasts aren't available for this home, so banks are shown as they stand now.",
    noForecastHistoryNote:
        "Solar forecasts aren't available for this home, so banks follow your last four weeks.",
    unobservedBalanceNote: "Some rate periods have no bank yet, so they're priced at the full rate.",
    staleMessage:
        'Recent energy readings are more than an hour old, so Smart Shift cannot recommend a start time yet.',
    missingRatePlanMessage: 'Add a Rate Plan so Smart Shift can compare costs.',
    incompleteBalanceMessage: "Some rate periods or bank data are missing, so costs can't be compared.",
    billingCycleMessage:
        "This job would continue beyond the current billing cycle, so its current bank can't be used for the estimate.",
    tooLongMessage: 'This job is longer than the time Smart Shift can compare right now.',
    noEnergyMessage: 'This car is already at its target charge, so no energy is needed right now.',
    cannotCompareMessage: "Smart Shift can't compare start times for this job right now.",
} as const;

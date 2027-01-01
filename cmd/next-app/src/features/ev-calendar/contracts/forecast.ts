import type { VehicleCurrentSoc } from './vehicle';
import type { CalendarSubscription } from './calendar';

export interface DailyDrivingTotalDTO {
    /** Site-local `YYYY-MM-DD`. */
    date: string;
    totalWallKwh: number;
    tripCount: number;
}

export interface PlannedChargeSessionDTO {
    startAt: string;
    endAt: string;
    deadlineAt: string;
    wallKwh: number;
    fromSocPct: number;
    toSocPct: number;
    periodName: string;
    estimatedCost: number;
    baselineCost: number;
    estimatedSavings: number;
    usesExportCushion: boolean;
    exportCushionKwh: number;
    gridKwh: number;
    coveredThroughDate: string;
    needsChargingStop?: boolean;
}

export type VehicleChargePlanStatus =
    | 'planned'
    | 'covered'
    | 'no_driving'
    | 'missing_efficiency'
    | 'missing_tariff'
    | 'insufficient_time'
    | 'exceeds_capacity';

export interface VehicleChargePlanDTO {
    availabilityRevision?: string;
    temperatureAdjusted?: boolean;
    vehicleJobId: string;
    vehicleName: string;
    capacityKwh: number;
    targetStateOfCharge: number;
    comfortFloorPct: number;
    estimatedSoc: VehicleCurrentSoc;
    status: VehicleChargePlanStatus;
    mode: 'single_big_charge' | 'two_charges' | null;
    avoidedChargeNote: string | null;
    total10DayWallKwh: number;
    coveredDays: number;
    dailyTotals: DailyDrivingTotalDTO[];
    charge1: PlannedChargeSessionDTO | null;
    charge2: PlannedChargeSessionDTO | null;
    /** Wire-only first top-up when even a full battery cannot cover the drive. */
    stopCharge?: PlannedChargeSessionDTO;
    additionalCharges?: PlannedChargeSessionDTO[];
    /** Even a full home charge cannot preserve the reserve for a driving block. */
    needsChargingStop?: boolean;
}

export interface DetectedEvChargeCandidate {
    vehicleJobId: string;
    vehicleName: string;
    estimatedSocPct: number;
    /** Pre-clamp SoC when still < 0 after confirming a partial set of runs so later runs reconcile accurately. */
    unclampedSocPct?: number;
}

export interface DetectedEvChargePrompt {
    vehicleJobId: string;
    vehicleName: string;
    addedWallKwh: number;
    estimatedSocPct: number;
    chargeEndedAt: string;
    candidates: DetectedEvChargeCandidate[];
}

export interface EvCalendarBillSummaryDTO {
    hasPlannedCharges: boolean;
    totalPlannedWallKwh: number;
    totalEstimatedCost: number;
    totalExportCushionKwh: number;
    totalGridKwh: number;
    currencyCode: string;
}

export interface EvCalendarForecastDTO {
    siteId: string;
    timeZone: string;
    currencyCode: string;
    hasCalendars: boolean;
    subscriptions: CalendarSubscription[];
    lastSyncedAt: string | null;
    syncStatus: string | null;
    /** Household estimate validity, independent of the viewer's feed diagnostics. */
    hasStaleTripEstimates?: boolean;
    calendarSummary?: string;
    /** Only what the owner can do about their trips, for a page that shows the count itself. */
    calendarAdvice?: string;
    detectedCharge: DetectedEvChargePrompt | null;
    vehicles: VehicleChargePlanDTO[];
    billSummary: EvCalendarBillSummaryDTO;
    generatedAt: string;
    /** True when stale calendars were served from cache while a non-blocking sync runs. */
    syncPending?: boolean;
}

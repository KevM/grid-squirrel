import type { MobileBillPeriod } from '@/lib/mobile-dashboard-contract';
import type { BillOutlookPoint } from './domain/bill-outlook-history';

export interface BillOutlookPeriodDTO {
    tariffName: string;
    periodName: string;
    netGridKwh: number;
}

export interface BillOutlookTariffDTO {
    start: string;
    end: string;
    periodKey: string;
    name: string;
    buyRate: number;
    sellRate: number;
    tariffName: string;
    periodName: string;
}

export interface BillOutlookShiftDTO {
    cushion: BillOutlookTariffDTO;
    gap: BillOutlookTariffDTO;
    energyKwh: number;
    savings: number;
}

export interface SolarForecastAttribution {
    label: string;
    url: string;
}

export interface BillOutlookViewModel {
    siteId: string;
    siteName: string;
    timeZone: string;
    currency: string;
    cycleStart: string;
    cycleEnd: string;
    now: string;
    observedThrough: string | null;
    estimatedCostSoFar: number | null;
    periodsSoFar: MobileBillPeriod[];
    recordedPoints: BillOutlookPoint[];
    projectedPoints: BillOutlookPoint[];
    usesSolar: boolean;
    usesHistory: boolean;
    bestShift: BillOutlookShiftDTO | null;
    isCompleteHistory: boolean;
    isIncompleteAttribution: boolean;
    solarAttribution: SolarForecastAttribution | null;
}

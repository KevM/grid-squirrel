export type TripSkipReason = 'over_driving_limit' | 'location_not_found';

const calendarColors = ['gray', 'pink', 'brown', 'gold'] as const;
export type CalendarColor = typeof calendarColors[number];

export function isCalendarColor(value: unknown): value is CalendarColor {
    return calendarColors.some(color => color === value);
}

export interface CalendarSubscription {
    color?: CalendarColor;
    matchedTags?: string[] | null;
    id: string;
    siteId: string;
    label: string;
    /** Host only, for display; the full URL is never returned. */
    urlHost: string;
    taggedOnly: boolean;
    maxRoundTripMiles: number;
    lastFetchedAt: string | null;
    lastParsedAt: string | null;
    lastStatus: string | null;
    createdAt: string;
    updatedAt: string;
}

export interface TripForecast {
    /** The home changed after this route was planned. */
    homeChanged?: boolean;
    id: number;
    subscriptionId: string;
    vehicleJobId: string;
    eventUidHash: string;
    /** Site-local `YYYY-MM-DD`. */
    date: string;
    startAt: string;
    endAt: string;
    /** Travel-adjusted time the car leaves home (falls back to `startAt` when absent). */
    departAt?: string | null;
    /** Travel-adjusted time the car returns home (falls back to `endAt` when absent). */
    returnAt?: string | null;
    displayTitle: string;
    distanceMiles: number | null;
    estimatedWallKwh: number | null;
    returnWallKwh?: number | null;
    chainedFromPrevious: boolean;
    chainOverride?: boolean | null;
    excluded: boolean;
    skipReason: TripSkipReason | null;
}

export interface IgnoredLocation {
    id: number;
    label: string;
    createdAt: string;
}

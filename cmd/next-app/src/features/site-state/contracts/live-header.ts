import type { MobileLivePowerContract } from '@/lib/mobile-dashboard-contract';
import type { LoadGlyph } from '@/features/load-planning/domain/load-profiles';

export interface SiteLiveSparklinePoint {
    timestamp: string;
    watts: number;
}

export interface SiteLiveSparklines {
    solar: SiteLiveSparklinePoint[];
    grid: SiteLiveSparklinePoint[];
    load: SiteLiveSparklinePoint[];
}

export interface SiteLiveSparklineScale {
    minWatts: number;
    maxWatts: number;
}

export interface SiteLiveSparklineScales {
    solar: SiteLiveSparklineScale;
    grid: SiteLiveSparklineScale;
    load: SiteLiveSparklineScale;
}

export interface SiteLiveDataHeadroom {
    surplusKwh: number;
    periodName: string;
    glyph: LoadGlyph | null;
    profileLabel: string | null;
}

/** Everything the live header strip shows, derived locally from the store. */
export interface SiteLiveView {
    status: 'loading' | 'ready' | 'unavailable';
    power: MobileLivePowerContract | null;
    sparklines: SiteLiveSparklines;
    sparklineScales: SiteLiveSparklineScales;
    loadHeadroom: SiteLiveDataHeadroom | null;
    activeTariff: string;
    connectionRequired: boolean;
}

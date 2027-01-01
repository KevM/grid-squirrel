import type { SiteLiveView, SiteLiveSparklines, SiteLiveSparklineScales } from '../contracts/live-header';

const EMPTY_SPARKLINES: SiteLiveSparklines = { solar: [], grid: [], load: [] };
const ZERO_SCALE = { minWatts: 0, maxWatts: 0 };
const EMPTY_SCALES: SiteLiveSparklineScales = { solar: ZERO_SCALE, grid: ZERO_SCALE, load: ZERO_SCALE };

export const EMPTY_SITE_LIVE_VIEW: SiteLiveView = {
    status: 'loading',
    power: null,
    sparklines: EMPTY_SPARKLINES,
    sparklineScales: EMPTY_SCALES,
    loadHeadroom: null,
    activeTariff: 'Unknown',
    connectionRequired: false,
};

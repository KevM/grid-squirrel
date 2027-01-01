import { ACTIVITY_WATTS, getBatteryActivity, type BatteryActivity } from './live-indicators';

export interface HeaderMetricsModel {
    solarFormatted: string;
    gridFormatted: string;
    loadFormatted: string;
    gridDirection: 'import' | 'export' | 'none';
    /** Null when the charge reading is too old to show as current. */
    batteryPercentage: number | null;
    batteryActivity: BatteryActivity;
}

/** One live power reading (`GET /api/site/[id]/power`'s `live` plus `stateOfCharge`). */
export interface HeaderPowerReading {
    solarPower: number;
    loadPower: number;
    batteryPower: number;
    gridPower: number;
    stateOfCharge: number | null;
}

export function buildHeaderMetricsModel(stats: HeaderPowerReading): HeaderMetricsModel {
    const gridDirection = stats.gridPower > ACTIVITY_WATTS ? 'import'
        : stats.gridPower < -ACTIVITY_WATTS ? 'export' : 'none';

    return {
        solarFormatted: formatKw(stats.solarPower),
        gridFormatted: formatKw(stats.gridPower),
        loadFormatted: formatKw(stats.loadPower),
        gridDirection,
        batteryPercentage: stats.stateOfCharge,
        batteryActivity: getBatteryActivity(stats.batteryPower),
    };
}

function formatKw(watts: number) {
    return (Math.abs(watts) / 1000).toFixed(1);
}

export const ACTIVITY_WATTS = 100;

export type BatteryActivity = 'charging' | 'discharging' | 'idle';

export function getBatteryActivity(powerWatts: number): BatteryActivity {
    if (powerWatts < -ACTIVITY_WATTS) return 'charging';
    if (powerWatts > ACTIVITY_WATTS) return 'discharging';
    return 'idle';
}

import { expect, it } from 'vitest';
import { selectBatteryReading } from './battery-reading';

const nowMs = Date.parse('2026-12-01T12:00:00Z');
const cutoff = nowMs - 20 * 60_000;
const inputs = {
    nowMs,
    lastLiveRefreshAt: nowMs,
    liveStatus: { timestamp: new Date(cutoff).toISOString(), percentage_charged: 0, battery_power: -51 },
    latestData: { timestamp: new Date(nowMs), batterySoc: 42 },
    latestSeriesSoc: { timestamp: new Date(cutoff), value: 21 },
};

it('accepts zero at exactly twenty minutes and uses fresh power for direction', () => {
    expect(selectBatteryReading(inputs)).toMatchObject({ batterySoc: 0, batteryStatus: 'charging', isSocStale: false });
});

it.each([cutoff - 1, nowMs + 1])('rejects out-of-window cache and source times independently (%s)', time => {
    for (const override of [
        { lastLiveRefreshAt: time },
        { liveStatus: { ...inputs.liveStatus, timestamp: new Date(time).toISOString() } },
    ]) {
        expect(selectBatteryReading({ ...inputs, ...override })).toMatchObject({
            batterySoc: 42, batteryStatus: 'idle', isSocStale: true,
        });
    }
});

it('falls back to the series and then unknown when no recent row remains', () => {
    const stale = { ...inputs, liveStatus: undefined, latestData: { timestamp: new Date(nowMs + 1), batterySoc: 75 } };
    expect(selectBatteryReading(stale).batterySoc).toBe(21);
    expect(selectBatteryReading({ ...stale, latestSeriesSoc: null }).batterySoc).toBeNull();
});

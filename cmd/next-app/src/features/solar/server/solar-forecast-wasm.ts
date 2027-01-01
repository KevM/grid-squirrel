import { buildSiteTimeZone, callPWUsageCoreJson } from '@/lib/pwusage-core-wasm';
import type {
    OpenMeteoForecastInput, SolarForecastHourEnergy, SolarForecastIntervalDTO, SolarForecastCorrectInput, SolarForecastCorrectOutput,
} from '../contracts/forecast';

interface OpenMeteoForecastOutput {
    intervals: SolarForecastIntervalDTO[];
    rawHours: SolarForecastHourEnergy[];
}

export async function computeOpenMeteoForecastWasm(
    input: OpenMeteoForecastInput,
): Promise<OpenMeteoForecastOutput> {
    const siteTimeZone = buildSiteTimeZone(input.timeZone, input.windowStartSec, input.windowEndSec);
    return callPWUsageCoreJson<unknown, OpenMeteoForecastOutput>(
        'solar_forecast_open_meteo',
        {
            weather: input.weather,
            layout: input.layout,
            location: input.location,
            windowStart: input.windowStartSec,
            windowEnd: input.windowEndSec,
            siteTimeZone,
            retainingAdjacentDays: input.retainingAdjacentDays,
        },
    );
}

export async function correctSolarForecastWasm(
    input: SolarForecastCorrectInput,
): Promise<SolarForecastCorrectOutput> {
    let startSec = Math.min(input.nowSec - 15 * 86_400, input.fetchedAtSec);
    for (const item of input.actuals) {
        if (item.hourStartSec < startSec) startSec = item.hourStartSec;
    }
    for (const item of input.sameDayPastForecast) {
        if (item.hourStartSec < startSec) startSec = item.hourStartSec;
    }
    for (const item of input.dayAheadPastForecast) {
        if (item.hourStartSec < startSec) startSec = item.hourStartSec;
    }
    for (const item of input.laterDaysPastForecast) {
        if (item.hourStartSec < startSec) startSec = item.hourStartSec;
    }
    let endSec = Math.max(input.nowSec, input.fetchedAtSec);
    for (const interval of input.intervals) {
        if (interval.periodStart < startSec) startSec = interval.periodStart;
        if (interval.periodEnd > endSec) endSec = interval.periodEnd;
    }
    const siteTimeZone = buildSiteTimeZone(input.timeZone, startSec, endSec);
    return callPWUsageCoreJson('solar_forecast_correct', {
        intervals: input.intervals,
        fetchedAt: input.fetchedAtSec,
        now: input.nowSec,
        siteTimeZone,
        acClipKw: input.acClipKw ?? null,
        sameDayPastForecast: input.sameDayPastForecast.map(item => ({
            hourStart: item.hourStartSec,
            energyWh: item.energyWh,
        })),
        dayAheadPastForecast: input.dayAheadPastForecast.map(item => ({
            hourStart: item.hourStartSec,
            energyWh: item.energyWh,
        })),
        laterDaysPastForecast: input.laterDaysPastForecast.map(item => ({
            hourStart: item.hourStartSec,
            energyWh: item.energyWh,
        })),
        actuals: input.actuals.map(item => ({
            hourStart: item.hourStartSec,
            wh: item.energyWh,
            complete: item.complete,
        })),
    });
}

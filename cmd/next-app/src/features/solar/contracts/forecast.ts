import type { SolarLayoutDTO } from './layout';

export interface OpenMeteoWeatherHourlyDTO {
    time: number[];
    temperature_2m?: Array<number | null>;
    shortwave_radiation: Array<number | null>;
    direct_normal_irradiance: Array<number | null>;
    diffuse_radiation: Array<number | null>;
}

export interface OpenMeteoWeatherDTO {
    utc_offset_seconds: number;
    hourly_units: Record<string, string>;
    hourly: OpenMeteoWeatherHourlyDTO;
}

export interface SolarHomeLocationDTO {
    latitude: number;
    longitude: number;
}

export interface SolarForecastIntervalDTO {
    /** UTC epoch seconds. */
    periodStart: number;
    /** UTC epoch seconds. */
    periodEnd: number;
    powerKw: number;
    cautiousPowerKw?: number | null;
}

export interface OpenMeteoForecastInput {
    weather: OpenMeteoWeatherDTO;
    layout: SolarLayoutDTO;
    location: SolarHomeLocationDTO;
    /** UTC epoch seconds. */
    windowStartSec: number;
    /** UTC epoch seconds. */
    windowEndSec: number;
    timeZone: string;
    retainingAdjacentDays?: boolean;
}

export interface SolarForecastHourEnergy {
    /** UTC epoch seconds for the hour start. */
    hourStartSec: number;
    energyWh: number;
}

export interface SolarActualsHourDTO {
    /** UTC epoch seconds for the hour start. */
    hourStartSec: number;
    energyWh: number;
    complete: boolean;
}

export interface SolarForecastCorrectInput {
    intervals: SolarForecastIntervalDTO[];
    /** UTC epoch seconds. */
    fetchedAtSec: number;
    /** UTC epoch seconds. */
    nowSec: number;
    timeZone: string;
    acClipKw?: number | null;
    sameDayPastForecast: SolarForecastHourEnergy[];
    dayAheadPastForecast: SolarForecastHourEnergy[];
    laterDaysPastForecast: SolarForecastHourEnergy[];
    actuals: SolarActualsHourDTO[];
}

export interface SolarForecastCorrectionDTO {
    hourFactors: Record<string, number>;
    fallbackFactor: number;
    samples: number;
}

export interface SolarForecastCorrectOutput {
    sameDay: SolarForecastCorrectionDTO;
    dayAhead: SolarForecastCorrectionDTO;
    laterDays: SolarForecastCorrectionDTO;
    intervals: SolarForecastIntervalDTO[];
}

export type SolarForecastResult =
  | {
      status: 'ready';
      temperatureC?: Record<number, number>;
      intervals: SolarForecastIntervalDTO[];
      fetchedAtSec: number;
      attribution: { label: string; url: string };
    }
  | {
      status: 'none';
    };

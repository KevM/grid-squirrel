import type { ForecastCorrectionDeps } from './forecast-correction';
import { OpenMeteoClient } from './open-meteo-client';
import { ForecastHistory } from './forecast-history';
import { OpenMeteoLedger } from './open-meteo-ledger';
import { aggregateSolarActuals } from './solar-actuals';
import { SolarForecastRepo } from './solar-forecast-repo';
import { computeOpenMeteoForecastWasm, correctSolarForecastWasm } from './solar-forecast-wasm';
import { SolarLayoutRepo } from './solar-layout-repo';

const DEFAULT_MAX_PER_HOUR = 60;

export interface SolarForecastServiceDeps extends Partial<ForecastCorrectionDeps> {
  layoutRepo?: Pick<SolarLayoutRepo, 'getBySiteId'>;
  forecastRepo?: SolarForecastRepo;
  ledger?: Pick<OpenMeteoLedger, 'reserveOpenMeteoSlot' | 'recordOpenMeteoDeferral' | 'isOpenMeteoDeferred'>;
  openMeteoClient?: OpenMeteoClient;
  maxPerHour?: number;
}

export function resolveDeps(deps?: SolarForecastServiceDeps) {
  return {
    layoutRepo: deps?.layoutRepo ?? new SolarLayoutRepo(),
    forecastRepo: deps?.forecastRepo ?? new SolarForecastRepo(),
    history: deps?.history ?? new ForecastHistory(),
    ledger: deps?.ledger ?? new OpenMeteoLedger(),
    openMeteoClient: deps?.openMeteoClient ?? new OpenMeteoClient(),
    readActuals:
      deps?.readActuals ??
      ((params: { siteId: string; timeZone: string; now: Date }) => aggregateSolarActuals(params)),
    computeForecastWasm: deps?.computeForecastWasm ?? computeOpenMeteoForecastWasm,
    correctForecastWasm: deps?.correctForecastWasm ?? correctSolarForecastWasm,
    maxPerHour: deps?.maxPerHour ?? (Number(process.env.OPEN_METEO_MAX_PER_HOUR) || DEFAULT_MAX_PER_HOUR),
  };
}

export type ForecastDependencies = ReturnType<typeof resolveDeps>;

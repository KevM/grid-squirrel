import type { Tariff } from '@/lib/db-types';
import { parseTariffContent } from '@/lib/importer/tariff-parser';
import type { TariffV2 } from '@/lib/tesla-client';
import { decompileTariffToSeasons, tariffHasDaySpecificSchedules } from '../domain/tariff-timeline';

/** The importer's parse of Tesla's stored `tariff_content_v2`, in the shape a saved plan has. */
function tariffFromTeslaContent(content: TariffV2): Tariff {
  const parsed = parseTariffContent(content, 'Site');
  return {
    id: 0,
    site_id: '',
    updated: new Date(0),
    name: parsed.name,
    seasons: parsed.seasons.map((season, seasonIndex) => ({
      id: seasonIndex,
      tariff_id: 0,
      ...season,
      schedules: season.schedules.map((schedule, i) => ({ id: i, season_id: seasonIndex, ...schedule })),
    })),
  };
}

/** Keep weekday-specific rules alongside the lossy weekday/weekend projection. */
export function readTeslaPlan(content: TariffV2) {
  const tariff = tariffFromTeslaContent(content);
  return {
    seasons: decompileTariffToSeasons(tariff),
    daySpecific: tariffHasDaySpecificSchedules(tariff),
    currency: content.currency,
  };
}

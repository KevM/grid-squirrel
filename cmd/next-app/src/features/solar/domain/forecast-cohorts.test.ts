import { describe, expect, it } from 'vitest';
import { groupForecastHours } from './forecast-cohorts';

const seconds = (iso: string) => Date.parse(iso) / 1000;
const hour = (iso: string, energyWh = 10) => ({ hourStartSec: seconds(iso), energyWh });

describe('forecast history by site day', () => {
  it('keeps both 1 AM readings when Chicago falls back and cuts off at the third midnight', () => {
    const first = hour('2026-11-01T06:00Z');
    const second = hour('2026-11-01T07:00Z');
    const groups = groupForecastHours(seconds('2026-11-01T04:30Z'), 'America/Chicago', [
      first, second, hour('2026-11-03T05:00Z'), hour('2026-11-03T06:00Z'),
    ]);
    expect(groups.map(g => [g.localDay, g.cohort])).toEqual([
      ['2026-11-01', 'day_ahead'], ['2026-11-02', 'later_days'],
    ]);
    expect(Object.keys(groups[0].hours)).toEqual([String(first.hourStartSec), String(second.hourStartSec)]);
    expect(Object.keys(groups[1].hours)).toHaveLength(1);
  });

  it('excludes earlier hours and invalid production while accepting zero at fetch time', () => {
    const now = seconds('2026-12-01T15:00Z');
    const groups = groupForecastHours(now, 'UTC', [
      hour('2026-12-01T14:00Z'), hour('2026-12-01T15:00Z', 0),
      hour('2026-12-01T16:00Z', -1), hour('2026-12-01T17:00Z', NaN),
    ]);
    expect(groups).toEqual([{
      cohort: 'same_day', localDay: '2026-12-01', hours: { [now]: { wh: 0, fetchedAt: now } },
    }]);
  });
});

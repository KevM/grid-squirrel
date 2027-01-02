import { expect, it } from 'vitest';
import { scheduleFromRow } from './schedule-row';
import { visibleReattributionStatus } from './reattribution-status';

it('keeps missing schedule fields distinct from zero rates and midnight', () => {
  const schedule = scheduleFromRow({
    id: '51', season_id: '9', name: 'Night', buy_rate: '0.25', sell_rate: '0',
    from_day_of_week: null, from_hour: '0', from_minute: '30',
    to_day_of_week: null, to_hour: '6', to_minute: null,
  });
  expect(schedule).toEqual({
    id: 51, season_id: 9, name: 'Night', buy_rate: 0.25, sell_rate: 0,
    from_day_of_week: null, from_hour: 0, from_minute: 30,
    to_day_of_week: null, to_hour: 6, to_minute: null,
  });
});

it('returns the same calendar dates for text and Date rows and hides idle work', () => {
  const row = {
    site_id: 'site', status: 'pending' as const, generation: 1, from_date: '2026-11-01',
    to_date: '2026-11-02', cursor_day_start: null, total_days: 2, processed_days: 0,
    updated_days: 0, attempt_count: 0, last_error: null, requested_by_user_id: null,
    updated_at: new Date('2026-11-03T12:00:00Z'),
  };
  const status = visibleReattributionStatus(row);
  expect(status).toMatchObject({ fromDate: row.from_date, toDate: row.to_date });
  expect(visibleReattributionStatus({
    ...row, from_date: new Date(row.from_date), to_date: new Date(row.to_date),
  })).toEqual(status);
  expect(visibleReattributionStatus({ ...row, to_date: null })?.toDate).toBeNull();
  expect(visibleReattributionStatus({ ...row, status: 'idle' })).toBeNull();
  expect(visibleReattributionStatus(undefined)).toBeNull();
});

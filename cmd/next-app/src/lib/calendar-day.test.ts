import { expect, it } from 'vitest';
import { addCalendarDays, diffDaysYmd, siteLocalDateString } from './calendar-day';

it.each(['2024-02-28', '2026-03-07', '2026-10-31', '2026-12-31'])('counts whole days from %s', from => {
    const until = addCalendarDays(from, 2);
    expect(diffDaysYmd(from, until)).toBe(2);
    expect(addCalendarDays(until, -2)).toBe(from);
});

it('selects the calendar day in the requested zone', () => {
    const instant = new Date('2026-01-01T05:30:00Z');
    expect(siteLocalDateString(instant, 'America/Chicago')).toBe('2025-12-31');
    expect(siteLocalDateString(instant, 'Asia/Tokyo')).toBe('2026-01-01');
});

import { expect, it } from 'vitest';
import { calendarRequest, energyHistory, soeHistory } from './tesla-calendar-history';

it.each(['energy', 'soe'] as const)('encodes both offsets of a 25-hour %s day', kind => {
    const { path } = calendarRequest(kind, new Date('2026-11-01T05:00Z'), new Date('2026-11-02T06:00Z'), 'day', 'America/Chicago');
    const [endpoint, params] = path.split('?');
    expect(endpoint).toBe('calendar_history');
    expect(Object.fromEntries(new URLSearchParams(params))).toEqual({
        kind, period: 'day', time_zone: 'America/Chicago',
        start_date: '2026-11-01T00:00:00-05:00', end_date: '2026-11-02T00:00:00-06:00',
    });
});

it.each([
    ['UTC', '00:00:00+00:00'],
    ['Asia/Kathmandu', '05:45:00+05:45'],
    ['America/St_Johns', '21:30:00-02:30'],
])('uses the site offset for %s regardless of the process timezone', (zone, time) => {
    const start = new Date('2026-07-01T00:00Z');
    expect(calendarRequest('soe', start, start, 'hour', zone).from.split('T')[1]).toBe(time);
});

it('does not interchange empty calendar responses', () => {
    expect(energyHistory({ response: { serial_number: '' } })).toEqual([]);
    expect(soeHistory({ response: '' })).toEqual([]);
    expect(() => energyHistory({ response: '' })).toThrow('Malformed Tesla energy history');
    expect(() => soeHistory({ response: { serial_number: '' } })).toThrow('Malformed Tesla SOE history');
});

import { describe, expect, it } from 'vitest';
import { Temporal } from '@js-temporal/polyfill';
import { resolveCarDrivingSettings } from '@/features/load-planning/domain/driving-settings';
import type { IcsEvent } from './ics-parse';
import type { EventInstance } from './ics-recurrence';
import {
    attributeTrips,
    carsForEvent,
    displayTitle,
    eventUidHash,
    extractTags,
    isVirtualLocation,
    locationHash,
    normalizeLocation,
    type CalendarCar,
} from './calendar-trips';

const BASE_CAR = { capacityKwh: 77, initialStateOfCharge: 40, targetStateOfCharge: 80, chargingLevel: 'level2' as const };
const car = (jobId: string, extra: Record<string, unknown> = {}): CalendarCar => ({
    jobId,
    driving: resolveCarDrivingSettings({ ...BASE_CAR, efficiencyMiPerKwh: 3.5, ...extra }),
});

function instance(overrides: Partial<IcsEvent> = {}, startIso = '2026-12-08T09:00:00-08:00[America/Los_Angeles]'): EventInstance {
    const start = Temporal.ZonedDateTime.from(startIso);
    return {
        event: {
            uid: 'uid-1', summary: 'Dentist', description: '', location: '500 Oak Ave, Palo Alto',
            status: null, transp: null,
            dtstart: { kind: 'datetime', local: start.toPlainDateTime(), utc: false, tzid: 'America/Los_Angeles' },
            dtend: null, duration: null, rrule: null, exdates: [], rdates: [], recurrenceId: null, thisAndFuture: false, attendees: [],
            ...overrides,
        },
        start,
        end: start.add({ hours: 1 }),
        recurrenceKey: start.toInstant().toString(),
    };
}

const options = (cars: CalendarCar[], extra: Partial<Parameters<typeof attributeTrips>[1]> = {}) => ({
    siteId: 's1', subscriptionId: 'sub-1', cars, taggedOnly: false, ignoredLocationHashes: new Set<string>(), ...extra,
});

describe('virtual locations', () => {
    it.each([
        'https://us02web.zoom.us/j/123456', 'Zoom', 'Microsoft Teams Meeting', 'meet.google.com/abc-defg-hij',
        'Phone', 'Online', 'WFH', 'Webex', '+1 (555) 010-2000', 'tel:+15550102000', 'TBD',
    ])('treats %s as virtual', location => {
        expect(isVirtualLocation(location)).toBe(true);
    });

    it.each(['Costco Wholesale, Mountain View', '1 Infinite Loop, Cupertino, CA', 'YMCA', 'Teams practice field at Lincoln Park'])(
        'treats %s as a place', location => {
            expect(isVirtualLocation(location)).toBe(false);
        },
    );
});

describe('tags, titles and hashes', () => {
    it('extracts case-insensitive #tags but not URL fragments or mid-word hashes', () => {
        expect(extractTags('Soccer #Ioniq5 (#model_3)', 'Bring cleats #IONIQ5\nhttps://x.example/#anchor c#sharp'))
            .toEqual(['ioniq5', 'model_3']);
    });

    it('drops tags from the title and truncates to 60 characters', () => {
        expect(displayTitle('Soccer practice #ioniq5')).toBe('Soccer practice');
        const long = displayTitle('A'.repeat(80));
        expect([...long]).toHaveLength(60);
        expect(long.endsWith('…')).toBe(true);
        expect(displayTitle('#ioniq5')).toBe('Calendar event');
    });

    it('hashes locations per site after normalizing, and UIDs per instance', () => {
        expect(normalizeLocation('  123 Main St., Suite #4 ')).toBe('123 main st suite 4');
        expect(locationHash('s1', '123 Main St.')).toBe(locationHash('s1', '123 main st'));
        expect(locationHash('s1', '123 Main St.')).not.toBe(locationHash('s2', '123 Main St.'));
        expect(eventUidHash('sub', 'uid', 'a')).toMatch(/^[0-9a-f]{64}$/);
        expect(eventUidHash('sub', 'uid', 'a')).not.toBe(eventUidHash('sub', 'uid', 'b'));
    });
});

describe('carsForEvent', () => {
    const ioniq = car('ioniq', { calendarTags: ['ioniq5'] });
    const model3 = car('model3', { calendarTags: ['m3'], isDefaultCalendarCar: true });

    it('matches every tagged car and uses the default only for untagged events', () => {
        expect(carsForEvent(['ioniq5'], [ioniq, model3], false).map(c => c.jobId)).toEqual(['ioniq']);
        expect(carsForEvent(['ioniq5', 'm3'], [ioniq, model3], false).map(c => c.jobId)).toEqual(['ioniq', 'model3']);
        expect(carsForEvent([], [ioniq, model3], false).map(c => c.jobId)).toEqual(['model3']);
        expect(carsForEvent(['bolt'], [ioniq, model3], false)).toEqual([]);
        expect(carsForEvent(['bolt', 'ioniq5'], [ioniq, model3], false)).toEqual([ioniq]);
        expect(carsForEvent([], [ioniq, model3], true)).toEqual([]);
    });

    it('honors configured numeric tags but treats other numbers as ordinary references', () => {
        const numbered = car('numbered', { calendarTags: ['1'] });
        expect(carsForEvent(['1'], [numbered, model3], false)).toEqual([numbered]);
        expect(carsForEvent(['204'], [numbered, model3], false)).toEqual([model3]);
        expect(carsForEvent(['1'], [numbered, model3], true)).toEqual([numbered]);
        expect(carsForEvent(['204'], [numbered, model3], true)).toEqual([]);
        expect(carsForEvent(['204', 'bolt'], [ioniq], false)).toEqual([]);
        expect(carsForEvent(['bolt', 'ioniq5'], [ioniq, model3], true)).toEqual([ioniq]);
    });

    it('uses a lone EV as the default, but never guesses between several unmarked cars', () => {
        expect(carsForEvent([], [ioniq], false).map(c => c.jobId)).toEqual(['ioniq']);
        expect(carsForEvent([], [ioniq, car('other')], false)).toEqual([]);
    });
});

describe('attributeTrips', () => {
    it('reports only distinct configured tags in driving events, including notes', () => {
        const result = attributeTrips([
            instance({ summary: '#M3 #private', description: '#ioniq #m3' }),
            instance({ summary: '#m3' }),
            instance({ summary: '#other', location: '' }),
        ], options([car('car', { calendarTags: ['m3', 'ioniq', 'other'] })]));
        expect(result.matchedTags).toEqual(['ioniq', 'm3']);
    });

    it('skips unmatched tags in titles and notes even with a single default car', () => {
        const onlyCar = car('ionic5', { calendarTags: ['ionic5'], isDefaultCalendarCar: true });
        const result = attributeTrips([
            instance({ uid: 'title', summary: 'Practice #bolt' }),
            instance({ uid: 'notes', description: 'Drive #Bolt' }),
            instance({ uid: 'untagged', summary: 'Groceries' }),
        ], options([onlyCar]));
        expect(result.excluded.no_vehicle).toBe(2);
        expect(result.trips.map(trip => trip.displayTitle)).toEqual(['Groceries']);
    });

    it.each([
        ['Soccer Game #3', 'Suite #204'],
        ['Appointment', 'Gate code: #4589'],
        ['Dinner', '<p style="color:#333333; background: #f5f5f5;">Table for 4</p>'],
        ['Meeting', '<style>p { color: #1a73e8; }</style><p>Office</p>'],
    ])('keeps ordinary references and formatting on the default car: %s %s', (summary, description) => {
        const result = attributeTrips([instance({ summary, description })], options([car('default')]));
        expect(result.trips.map(trip => trip.vehicleJobId)).toEqual(['default']);
    });

    it.each([
        ['https://example.org/<b>#anchor</b>', ['default']],
        ['C<b>#sharp</b>', ['default']],
        ['<!-- #bolt -->Office', ['default']],
        ['<b>#m3</b>0', []],
        ['Drive #m3<span hidden>0</span>', ['other']],
        ['Drive #m3<span>0</span>', []],
        ['<div hidden>#m3</div>', ['default']],
        ['<span style="color: red; DISPLAY: none !important;">#bolt</span>Office', ['default']],
        ['#m<div hidden><span>#bolt</span><br><b hidden>0</b></div>3', ['other']],
        ['<div style="display:none"><span> #m3</span></div>#bolt', []],
        ['<div style="display:block">#m3</div>', ['other']],
        ['<b>#m</b>3', ['other']],
        ['<style/>#m3', ['other']],
        ['<span title="a > b" style="color:#1a73e8">Office</span>', ['default']],
        ['<head><title>#bolt</title></head><script> #bolt </script><template>#bolt</template>Office', ['default']],
        ['Office<br>#m3', ['other']],
        ['<p>Office</p><p>#bolt</p>', []],
        ['Office&nbsp;#m3', ['other']],
    ])('matches tags in the visible text of %s', (description, expected) => {
        const cars = [
            car('default', { isDefaultCalendarCar: true }),
            car('other', { calendarTags: ['m3'] }),
        ];
        const result = attributeTrips([instance({ description })], options(cars));
        expect(result.trips.map(trip => trip.vehicleJobId)).toEqual(expected);
    });

    it('reads visible tags in formatted notes alongside title tags', () => {
        const cars = [car('default'), car('other', { calendarTags: ['m3'] })];
        const result = attributeTrips([
            instance({ uid: 'unknown', description: '<p>#bolt</p>' }),
            instance({ uid: 'mixed', summary: 'Trip #bolt', description: '<b style="color:#fff">#m3</b>' }),
        ], options(cars));
        expect(result.excluded.no_vehicle).toBe(1);
        expect(result.trips.map(trip => trip.vehicleJobId)).toEqual(['other']);
    });

    it('filters non-drives and counts each reason', () => {
        const ignored = locationHash('s1', 'Office');
        const result = attributeTrips([
            instance({ uid: 'none', location: '' }),
            instance({ uid: 'zoom', location: 'https://zoom.us/j/1' }),
            instance({ uid: 'free', transp: 'TRANSPARENT' }),
            instance({ uid: 'declined', attendees: [{ email: 'a@x.com', partstat: 'DECLINED' }] }),
            instance({ uid: 'office', location: 'office' }),
            instance({ uid: 'keep', summary: 'Costco run #ioniq5' }),
        ], options([car('ioniq', { calendarTags: ['ioniq5'] })], { ignoredLocationHashes: new Set([ignored]) }));
        expect(result.excluded).toEqual({
            no_location: 1, virtual: 1, declined: 1, transparent: 1, ignored_location: 1, no_vehicle: 0,
        });
        expect(result.trips).toHaveLength(1);
        expect(result.trips[0]).toMatchObject({ vehicleJobId: 'ioniq', localDate: '2026-12-08', displayTitle: 'Costco run' });
    });

    it('declines by the owner attendee when known, else only when everyone declined', () => {
        const attendees = [
            { email: 'me@home.example', partstat: 'DECLINED' },
            { email: 'friend@x.example', partstat: 'ACCEPTED' },
        ];
        const cars = [car('ioniq')];
        expect(attributeTrips([instance({ attendees })], options(cars)).trips).toHaveLength(1);
        expect(attributeTrips([instance({ attendees })], options(cars, { ownerEmails: ['ME@home.example'] })).trips).toHaveLength(0);
    });

    it('splits a shared calendar across cars by tag and skips untagged events when tagged-only', () => {
        const cars = [car('ioniq', { calendarTags: ['ioniq5'] }), car('m3', { calendarTags: ['m3'] })];
        const result = attributeTrips([
            instance({ uid: 'a', summary: 'Soccer #ioniq5' }),
            instance({ uid: 'b', description: 'Carpool #M3' }),
            instance({ uid: 'c', summary: 'Groceries' }),
        ], options(cars, { taggedOnly: true }));
        expect(result.trips.map(t => t.vehicleJobId)).toEqual(['ioniq', 'm3']);
        expect(result.excluded.no_vehicle).toBe(1);
    });
});

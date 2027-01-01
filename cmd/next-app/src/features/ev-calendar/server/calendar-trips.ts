import { createHash } from 'node:crypto';
import { Parser } from 'htmlparser2';
import type { Temporal } from '@js-temporal/polyfill';
import type { ResolvedCarDrivingSettings } from '@/features/load-planning/domain/driving-settings';
import type { EventInstance } from './ics-recurrence';

// Turns expanded calendar instances into driving trips attributed to EV jobs: drops events that
// are not drives, reads `#tag`s, and picks the car. Raw LOCATION text stays in memory only for
// the routing step; what is persisted is the hashed UID, a short title and derived numbers.

export const MAXIMUM_DISPLAY_TITLE_LENGTH = 60;

export type TripExclusionReason =
    | 'no_location'
    | 'virtual'
    | 'declined'
    | 'transparent'
    | 'ignored_location'
    | 'no_vehicle';

export interface CalendarCar {
    /** `SiteLoadProfile.id` of a `kind: 'car'` job. */
    jobId: string;
    driving: ResolvedCarDrivingSettings;
}

export interface CalendarTrip {
    subscriptionId: string;
    vehicleJobId: string;
    eventUidHash: string;
    /** Site-local `YYYY-MM-DD`. */
    localDate: string;
    start: Temporal.ZonedDateTime;
    end: Temporal.ZonedDateTime;
    displayTitle: string;
    /** Transient: geocoding input only, never persisted. */
    location: string;
    weatherLocation?: { latitude: number; longitude: number };
    locationHash: string;
}

export interface AttributionOptions {
    siteId: string;
    subscriptionId: string;
    cars: readonly CalendarCar[];
    /** Count only events with a known `#tag`. */
    taggedOnly: boolean;
    ignoredLocationHashes: ReadonlySet<string>;
    /**
     * The calendar owner's addresses, when known. With them, an event is declined when the
     * owner's ATTENDEE line says so; without them, only when every attendee declined.
     */
    ownerEmails?: readonly string[];
}

export interface AttributionResult {
    matchedTags: string[];
    trips: CalendarTrip[];
    excluded: Record<TripExclusionReason, number>;
}

// Hosts and words that mean a meeting is not a drive.
const VIRTUAL_HOSTS = /(?:zoom\.us|zoomgov\.com|meet\.google\.com|teams\.microsoft\.com|teams\.live\.com|webex\.com|gotomeeting\.com|whereby\.com|chime\.aws|meet\.jit\.si|facetime\.apple\.com)/i;
const VIRTUAL_WORDS = /\b(?:zoom|google meet|hangouts?|microsoft teams|teams meeting|webex|skype|facetime|gotomeeting|phone|conference call|dial[- ]in|online|virtual|wfh|work from home|tbd)\b/i;

/** True for meeting links, dial-ins and "online"-style placeholders. */
export function isVirtualLocation(location: string): boolean {
    const trimmed = location.trim();
    if (VIRTUAL_HOSTS.test(trimmed)) return true;
    if (/^(?:https?:\/\/|tel:|sip:)/i.test(trimmed)) return true;
    // A bare phone number, e.g. "+1 (555) 010-2000".
    if (/^\+?[\d\s().-]{7,}$/.test(trimmed)) return true;
    return VIRTUAL_WORDS.test(trimmed) && trimmed.split(/\s+/).length <= 4;
}

/** Lowercase, punctuation-free, single-spaced: "123 Main St., Suite 4" → "123 main st suite 4". */
export function normalizeLocation(location: string): string {
    return location
        .normalize('NFKC')
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, ' ')
        .trim();
}

/** Per-site salted SHA-256 of the normalized location, so the ignore list keeps no addresses. */
export function locationHash(siteId: string, location: string): string {
    return createHash('sha256').update(`${siteId}\0${normalizeLocation(location)}`).digest('hex');
}

/** SHA-256 of subscription, UID and the instance's original start, so raw UIDs are never stored. */
export function eventUidHash(subscriptionId: string, uid: string, recurrenceKey: string): string {
    return createHash('sha256').update(`${subscriptionId}\0${uid}\0${recurrenceKey}`).digest('hex');
}

const TAG = /(?:^|[\s(,;:])#([a-z0-9_-]{1,32})(?![a-z0-9_-])/gi;

const NOTE_BREAKS = new Set([
    'address', 'article', 'aside', 'blockquote', 'br', 'dd', 'div', 'dl', 'dt', 'footer',
    'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hr', 'li', 'main', 'ol', 'p', 'pre',
    'section', 'table', 'td', 'th', 'tr', 'ul',
]);
const NON_TEXT = new Set(['head', 'script', 'style', 'template']);
const DISPLAY_NONE = /(?:^|;)\s*display\s*:\s*none\s*(?:!\s*important\s*)?(?:;|$)/i;

// Inline formatting can split a tag, word or URL. Join text exactly across inline
// elements and separate blocks, without reading comments, attributes or CSS as tags.
function calendarNoteText(description: string): string {
    if (!description.includes('<') && !description.includes('&')) return description;
    const parts: string[] = [];
    let hiddenDepth = 0;
    const parser = new Parser({
        onopentag(name, attributes) {
            if (hiddenDepth || NON_TEXT.has(name) || Object.hasOwn(attributes, 'hidden')
                || DISPLAY_NONE.test(attributes.style ?? '')) {
                hiddenDepth++;
            } else if (NOTE_BREAKS.has(name)) {
                parts.push(' ');
            }
        },
        onclosetag(name) {
            if (hiddenDepth) hiddenDepth--;
            else if (NOTE_BREAKS.has(name)) parts.push(' ');
        },
        ontext(text) {
            if (!hiddenDepth) parts.push(text);
        },
    }, { recognizeSelfClosing: true });
    parser.end(description);
    return parts.join('');
}

/** Lowercase `#tag` tokens (without `#`) from any of the texts, in first-seen order. */
export function extractTags(...texts: string[]): string[] {
    const tags: string[] = [];
    for (const text of texts) {
        for (const match of text.matchAll(TAG)) {
            const tag = match[1].toLowerCase();
            if (!tags.includes(tag)) tags.push(tag);
        }
    }
    return tags;
}

/** The summary without `#tag`s, single-spaced, cut to 60 characters with an ellipsis. */
export function displayTitle(summary: string): string {
    const clean = summary.replace(TAG, ' ').replace(/\s+/g, ' ').trim() || 'Calendar event';
    if (clean.length <= MAXIMUM_DISPLAY_TITLE_LENGTH) return clean;
    return `${[...clean].slice(0, MAXIMUM_DISPLAY_TITLE_LENGTH - 1).join('').trimEnd()}…`;
}

function isDeclined(instance: EventInstance, ownerEmails: readonly string[] | undefined): boolean {
    const attendees = instance.event.attendees;
    if (attendees.length === 0) return false;
    if (ownerEmails && ownerEmails.length > 0) {
        const owners = new Set(ownerEmails.map(email => email.toLowerCase()));
        return attendees.some(a => a.email !== null && owners.has(a.email) && a.partstat === 'DECLINED');
    }
    return attendees.every(a => a.partstat === 'DECLINED');
}

/**
 * Tagged events go only to matching cars. Untagged events use the default unless
 * the calendar is tagged-only. A lone EV job is the default when none is marked.
 */
export function carsForEvent(tags: readonly string[], cars: readonly CalendarCar[], taggedOnly: boolean): CalendarCar[] {
    const matched = cars.filter(car => car.driving.calendarTags.some(tag => tags.includes(tag)));
    // A configured numeric tag wins. Otherwise references like "Room #204" are ordinary text.
    if (matched.length > 0 || taggedOnly || tags.some(tag => !/^\d+$/.test(tag))) return matched;
    const marked = cars.find(car => car.driving.isDefaultCalendarCar);
    if (marked) return [marked];
    return cars.length === 1 ? [cars[0]] : [];
}

/** Filters non-drives and attributes each remaining instance to its car(s). */
export function attributeTrips(instances: readonly EventInstance[], options: AttributionOptions): AttributionResult {
    const excluded: Record<TripExclusionReason, number> = {
        no_location: 0, virtual: 0, declined: 0, transparent: 0, ignored_location: 0, no_vehicle: 0,
    };
    const trips: CalendarTrip[] = [];
    const matchedTags = new Set<string>();
    for (const instance of instances) {
        const { event } = instance;
        const location = event.location.trim();
        if (!location) { excluded.no_location += 1; continue; }
        if (event.transp === 'TRANSPARENT') { excluded.transparent += 1; continue; }
        if (isDeclined(instance, options.ownerEmails)) { excluded.declined += 1; continue; }
        if (isVirtualLocation(location)) { excluded.virtual += 1; continue; }
        const hash = locationHash(options.siteId, location);
        if (options.ignoredLocationHashes.has(hash)) { excluded.ignored_location += 1; continue; }

        const tags = extractTags(event.summary, calendarNoteText(event.description));
        const cars = carsForEvent(tags, options.cars, options.taggedOnly);
        if (cars.length === 0) { excluded.no_vehicle += 1; continue; }
        for (const car of cars) {
            for (const tag of car.driving.calendarTags) {
                if (tags.includes(tag)) matchedTags.add(tag);
            }
        }
        const uidHash = eventUidHash(options.subscriptionId, event.uid, instance.recurrenceKey);
        for (const car of cars) {
            trips.push({
                subscriptionId: options.subscriptionId,
                vehicleJobId: car.jobId,
                eventUidHash: uidHash,
                localDate: instance.start.toPlainDate().toString(),
                start: instance.start,
                end: instance.end,
                displayTitle: displayTitle(event.summary),
                location,
                ...(event.weatherLocation ? { weatherLocation: event.weatherLocation } : {}),
                locationHash: hash,
            });
        }
    }
    return { trips, excluded, matchedTags: [...matchedTags].sort() };
}

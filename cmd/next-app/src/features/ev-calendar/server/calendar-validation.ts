export const MAXIMUM_CALENDAR_LABEL_LENGTH = 80;
export const MAXIMUM_IGNORED_LOCATION_LABEL_LENGTH = 60;
export const DEFAULT_MAX_ROUND_TRIP_MILES = 300;
export const MAXIMUM_ROUND_TRIP_MILES = 2000;

export class EvCalendarValidationError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'EvCalendarValidationError';
    }
}

export function validateLabel(value: unknown, max: number, what: string): string {
    if (typeof value !== 'string') throw new EvCalendarValidationError(`Enter a ${what}.`);
    const label = value.trim();
    if (label.length === 0 || label.length > max) {
        throw new EvCalendarValidationError(`${what[0].toUpperCase()}${what.slice(1)} must be 1 to ${max} characters.`);
    }
    return label;
}

import { Temporal } from '@js-temporal/polyfill';
import { expect, it } from 'vitest';
import { parseDateValue } from './ics-time';
import { parseRule, ruleEndedBefore } from './ics-rule';

it.each(['20240229', '20240229T235960Z', '20240229T090000'])('interprets UNTIL and event dates consistently for %s', raw => {
    const rule = parseRule('FREQ=DAILY;UNTIL=' + raw);
    expect(rule?.until).toEqual(parseDateValue(raw, {}));
    expect(rule?.until).not.toBeNull();
});

it('keeps inclusive date cutoffs local even for unsupported rules', () => {
    const start = Temporal.Instant.from('2026-03-09T06:30Z');
    const zone = 'America/Los_Angeles';
    expect(ruleEndedBefore('FREQ=HOURLY;UNTIL=20260308', start, zone)).toBe(false);
    expect(ruleEndedBefore('FREQ=HOURLY;UNTIL=20260307', start, zone)).toBe(true);
    expect(ruleEndedBefore('FREQ=HOURLY;UNTIL=20260309T063000Z', start, zone)).toBe(false);
    expect(ruleEndedBefore('FREQ=HOURLY;UNTIL=20260309T062959Z', start, zone)).toBe(true);
});

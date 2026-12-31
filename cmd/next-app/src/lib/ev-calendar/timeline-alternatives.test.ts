import { expect, it } from 'vitest';
import { gaps, parseRequest } from './timeline-alternatives';

it('merges absences, blocks holes in pricing and rejects sub-five-minute gaps', () => {
    expect(
        gaps(0, 4000, [
            { startSec: 1200, endSec: 2700 },
            { startSec: 600, endSec: 1800 },
            { startSec: 2900, endSec: 3100 },
        ]),
    ).toEqual([
        [0, 600],
        [3100, 4000],
    ]);
});

it('accepts only keys, never times, prices or duplicate constraints', () => {
    const edit = { kind: 'skip', sessionKey: 'charge-0' };
    const request = {
        vehicleJobId: 'car',
        revision: 'a'.repeat(64),
        token: '123.' + 'b'.repeat(64),
        sessionKey: 'charge-0',
        edits: [edit],
    };
    expect(parseRequest(request)).toEqual(request);
    expect(parseRequest({ ...request, edits: [edit, edit] })).toBeNull();
    expect(parseRequest({ ...request, edits: [{ ...edit, cost: 0 }] })).toBeNull();
});

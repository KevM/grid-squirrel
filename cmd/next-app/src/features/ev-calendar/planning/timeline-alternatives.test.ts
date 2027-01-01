import { expect, it } from 'vitest';
import { parseRequest } from './timeline-alternatives';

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

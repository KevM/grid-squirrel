import { beforeEach, describe, expect, it, vi } from 'vitest';

const { query } = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock('@/lib/db', () => ({ pool: { query } }));
import { consumeEmailChallenge } from './email-challenge-repo';

const challengeId = '11111111-1111-4111-8111-111111111111';

describe('consumeEmailChallenge input checks', () => {
    beforeEach(() => {
        query.mockReset();
    });

    it('a secret longer than 64 characters is bad_secret before anything is hashed or queried', async () => {
        await expect(consumeEmailChallenge(challengeId, { kind: 'link', secret: 'x'.repeat(65) }))
            .resolves.toEqual({ ok: false, reason: 'bad_secret' });
        expect(query).not.toHaveBeenCalled();
    });

    it('a code that is not exactly six digits is bad_secret before anything is queried', async () => {
        for (const secret of ['12345', '1234567', '12 456', '12345a']) {
            await expect(consumeEmailChallenge(challengeId, { kind: 'code', secret }))
                .resolves.toEqual({ ok: false, reason: 'bad_secret' });
        }
        expect(query).not.toHaveBeenCalled();
    });
});

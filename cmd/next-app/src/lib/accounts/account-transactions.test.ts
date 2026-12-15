import { expect, it, vi } from 'vitest';
import { createEmailChallenge } from './email-challenge-repo';
import { insertPasskey } from './passkey-repo';

const connect = vi.hoisted(() => vi.fn());
vi.mock('@/lib/db', () => ({ pool: { connect, query: vi.fn() } }));

it.each([
    ['passkey registration', () => insertPasskey({
        id: 'cred', sessionVersion: 0, userId: 'u1', publicKey: new Uint8Array([1]), counter: 0, transports: undefined, backedUp: false,
    })],
    ['email change', () => createEmailChallenge({ purpose: 'email_change', userId: 'u1', email: 'a@example.com' })],
] as const)('%s preserves the original failure and discards a client whose rollback fails', async (_, run) => {
    const original = new Error('query failed');
    const query = vi.fn().mockResolvedValueOnce({}).mockRejectedValueOnce(original).mockRejectedValueOnce(new Error('disconnected'));
    const release = vi.fn();
    connect.mockResolvedValueOnce({ query, release });

    await expect(run()).rejects.toBe(original);
    expect(query).toHaveBeenLastCalledWith('ROLLBACK');
    expect(release).toHaveBeenCalledExactlyOnceWith(true);
});

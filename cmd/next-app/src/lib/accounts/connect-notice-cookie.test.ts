import { describe, expect, it } from 'vitest';
import { readConnectNotice } from './connect-notice-cookie';

const jar = (value: unknown) => ({ get: () => ({ value: JSON.stringify(value) }) });

describe('readConnectNotice', () => {
    it.each(['connected', 'connected_no_products'])('reads %s without any identity fields', reason => {
        expect(readConnectNotice(jar({ reason, maskedEmail: 'j•••@example.com' }))).toEqual({ reason });
    });

    it('keeps a masked address the callback could have written', () => {
        expect(readConnectNotice(jar({ reason: 'owned_by_confirmed_account', maskedEmail: 'j•••@example.com' })))
            .toEqual({ reason: 'owned_by_confirmed_account', maskedEmail: 'j•••@example.com' });
    });

    it.each([
        ['free text', 'support. Call 555-0100 to recover it'],
        ['a full address', 'jane@example.com'],
        ['spaces in the domain', 'j•••@example.com now. Visit evil.example'],
        ['an overlong domain', `j•••@${'a'.repeat(254)}.com`],
    ])('drops %s planted in maskedEmail but keeps the reason', (_label, maskedEmail) => {
        expect(readConnectNotice(jar({ reason: 'owned_by_confirmed_account', maskedEmail })))
            .toEqual({ reason: 'owned_by_confirmed_account' });
    });

    it('ignores a masked address on any other reason', () => {
        expect(readConnectNotice(jar({ reason: 'no_energy_products', maskedEmail: 'j•••@example.com' })))
            .toEqual({ reason: 'no_energy_products' });
    });
});

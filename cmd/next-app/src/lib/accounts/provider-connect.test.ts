import { describe, expect, it } from 'vitest';
import {
    connectRefusalMessage,
    decideProviderConnect,
    maskEmail,
    type ConnectAccountSummary,
} from './provider-connect';

function account(overrides: Partial<ConnectAccountSummary> & { id: string }): ConnectAccountSummary {
    return {
        isActive: true,
        confirmedEmail: null,
        isEmpty: true,
        ...overrides,
    };
}

describe('decideProviderConnect', () => {
    it('returns same when both sides are the same account', () => {
        const signedIn = account({ id: 'acct-1', isEmpty: false, confirmedEmail: 'jane@example.com' });
        const resolved = account({ id: 'acct-1', isEmpty: false, confirmedEmail: 'jane@example.com' });
        expect(decideProviderConnect(signedIn, resolved)).toEqual({ kind: 'same' });
    });

    it('refuses resolved_account_inactive when the Tesla-side account is inactive', () => {
        const signedIn = account({ id: 'acct-1' });
        const resolved = account({ id: 'acct-2', isActive: false });
        expect(decideProviderConnect(signedIn, resolved)).toEqual({
            kind: 'refuse',
            reason: 'resolved_account_inactive',
        });
    });

    it('refuses signed_in_account_not_empty when the signed-in account already has data', () => {
        const signedIn = account({ id: 'acct-1', isEmpty: false });
        const resolved = account({ id: 'acct-2' });
        expect(decideProviderConnect(signedIn, resolved)).toEqual({
            kind: 'refuse',
            reason: 'signed_in_account_not_empty',
        });
    });

    it('refuses owned_by_confirmed_account with a masked email when the Tesla login has a confirmed owner', () => {
        const signedIn = account({ id: 'acct-1' });
        const resolved = account({ id: 'acct-2', isEmpty: false, confirmedEmail: 'jane@example.com' });
        expect(decideProviderConnect(signedIn, resolved)).toEqual({
            kind: 'refuse',
            reason: 'owned_by_confirmed_account',
            maskedEmail: 'j•••@example.com',
        });
    });

    it('folds an empty signed-in account into an unclaimed, active resolved account', () => {
        const signedIn = account({ id: 'acct-1' });
        const resolved = account({ id: 'acct-2' });
        expect(decideProviderConnect(signedIn, resolved)).toEqual({
            kind: 'fold',
            from: 'acct-1',
            into: 'acct-2',
        });
    });

    it('checks resolved_account_inactive before signed_in_account_not_empty', () => {
        const signedIn = account({ id: 'acct-1', isEmpty: false });
        const resolved = account({ id: 'acct-2', isActive: false });
        expect(decideProviderConnect(signedIn, resolved)).toEqual({
            kind: 'refuse',
            reason: 'resolved_account_inactive',
        });
    });

    it('checks signed_in_account_not_empty before owned_by_confirmed_account', () => {
        const signedIn = account({ id: 'acct-1', isEmpty: false });
        const resolved = account({ id: 'acct-2', confirmedEmail: 'jane@example.com' });
        expect(decideProviderConnect(signedIn, resolved)).toEqual({
            kind: 'refuse',
            reason: 'signed_in_account_not_empty',
        });
    });

    it('throws when the signed-in account is inactive, even if the accounts are the same', () => {
        const signedIn = account({ id: 'acct-1', isActive: false });
        const resolved = account({ id: 'acct-1', isActive: false });
        expect(() => decideProviderConnect(signedIn, resolved)).toThrow(new Error('signed-in account inactive'));
    });

    it('throws when the signed-in account is inactive and the resolved account differs', () => {
        const signedIn = account({ id: 'acct-1', isActive: false });
        const resolved = account({ id: 'acct-2' });
        expect(() => decideProviderConnect(signedIn, resolved)).toThrow(new Error('signed-in account inactive'));
    });
});

describe('maskEmail', () => {
    it('keeps the first character of the local part and the domain', () => {
        expect(maskEmail('a@example.com')).toBe('a•••@example.com');
    });

    it('keeps the first character as written and the domain casing unchanged', () => {
        expect(maskEmail('Jane.Doe@Example.com')).toBe('J•••@Example.com');
    });
});

describe('connectRefusalMessage', () => {
    it('returns the owned_by_confirmed_account copy with the masked address substituted', () => {
        expect(
            connectRefusalMessage({ kind: 'refuse', reason: 'owned_by_confirmed_account', maskedEmail: 'j•••@example.com' }),
        ).toBe(
            "This Tesla account is already connected to j•••@example.com. Sign in with that email, or have the owner invite you in the Tesla app.",
        );
    });

    it('returns the signed_in_account_not_empty copy', () => {
        expect(connectRefusalMessage({ kind: 'refuse', reason: 'signed_in_account_not_empty' })).toBe(
            'Your account is already connected to a different Tesla account.',
        );
    });

    it('returns the resolved_account_inactive copy', () => {
        expect(connectRefusalMessage({ kind: 'refuse', reason: 'resolved_account_inactive' })).toBe(
            "This Tesla account's Grid Squirrel account is closed. Contact support to reopen it.",
        );
    });

    it('returns the address-free owned copy when owned_by_confirmed_account has no masked address', () => {
        expect(connectRefusalMessage({ kind: 'refuse', reason: 'owned_by_confirmed_account' })).toBe(
            "This Tesla account is already connected to another Grid Squirrel account. Sign in with that account's email, or have the owner invite you in the Tesla app.",
        );
    });
});

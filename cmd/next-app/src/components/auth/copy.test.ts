import { describe, expect, it } from 'vitest';
import { verifyErrorMessage } from './copy';

describe('verifyErrorMessage', () => {
    it('asks for a sign-in first when the change link is opened without a session', () => {
        expect(verifyErrorMessage('unauthorized')).toBe('Sign in on this device first, then open the link again.');
    });

    it('explains an address that another account already uses', () => {
        expect(verifyErrorMessage('email_in_use')).toBe('That email is already used by another Grid Squirrel account.');
    });
});

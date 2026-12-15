import { describe, expect, it } from 'vitest';
import { safeCallbackPath } from '@/lib/web-session';
import { safeNextPath, verifyErrorMessage } from './copy';

describe('verifyErrorMessage', () => {
    it('asks for a sign-in first when the change link is opened without a session', () => {
        expect(verifyErrorMessage('unauthorized')).toBe('Sign in on this device first, then open the link again.');
    });

    it('explains an address that another account already uses', () => {
        expect(verifyErrorMessage('email_in_use')).toBe('That email is already used by another Grid Squirrel account.');
        expect(verifyErrorMessage('tesla_email_of_other_account')).toBe('That email belongs to another Grid Squirrel account. Use a different email, or sign in with this one to use that account.');
    });
});

describe('safeNextPath', () => {
    const cases: [string, string][] = [
        ['/site/1?a=b', '/site/1?a=b'],
        ['//evil.example.net', '/account'],
        ['/\\evil.example.net', '/account'],
        ['/\t/evil.example.net', '/account'],
        ['/\nevil', '/account'],
        ['https://evil.example.net', '/account'],
        ['evil', '/account'],
    ];
    it.each(cases)('%j -> %j', (input, expected) => {
        expect(safeNextPath(input)).toBe(expected);
    });

    it('agrees with the server rule on every case', () => {
        for (const [input] of cases) {
            expect(safeNextPath(input, '')).toBe(safeCallbackPath(input) ?? '');
        }
    });
});

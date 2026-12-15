import { describe, expect, it } from 'vitest';
import { SUPPORT_EMAIL } from '@/lib/brand';
import { buildChallengeEmail, buildEmailChangedNotice } from './sign-in-email';

const link = 'https://gridsquirrel.app/continue?token=abc&x=1';
const challenge = { code: '012345', link, rpHost: 'gridsquirrel.app' };

describe('buildChallengeEmail', () => {
    it('uses the sign-in code subject for purpose sign_in', () => {
        const email = buildChallengeEmail({ purpose: 'sign_in', ...challenge });

        expect(email.subject).toBe('Your Grid Squirrel sign-in code is 012345');
    });

    it('starts the plain text with the code sentence and ends with the autofill line', () => {
        const email = buildChallengeEmail({ purpose: 'sign_in', ...challenge });

        expect(email.text.startsWith('Your Grid Squirrel sign-in code is 012345.')).toBe(true);
        expect(email.text.trimEnd().endsWith('@gridsquirrel.app #012345')).toBe(true);
        expect(email.text).toContain(link);
    });

    it('says confirmation code for purpose email_change', () => {
        const email = buildChallengeEmail({ purpose: 'email_change', ...challenge });

        expect(email.subject).toBe('Your Grid Squirrel confirmation code is 012345');
        expect(email.text.startsWith('Your Grid Squirrel confirmation code is 012345.')).toBe(true);
        expect(email.text).toContain('confirmation code');
    });

    it('escapes the link in the HTML', () => {
        const email = buildChallengeEmail({ purpose: 'sign_in', ...challenge });

        expect(email.html).toContain('href="https://gridsquirrel.app/continue?token=abc&amp;x=1"');
        expect(email.html).not.toContain('token=abc&x=1');
    });

    it('keeps the HTML to the same text as the plain part', () => {
        const email = buildChallengeEmail({ purpose: 'sign_in', ...challenge });

        expect(email.html).toContain('Your Grid Squirrel sign-in code is 012345.');
        expect(email.html).toContain('@gridsquirrel.app #012345');
    });
});

describe('buildEmailChangedNotice', () => {
    const appUrl = 'https://gridsquirrel.app';

    it('uses the changed subject', () => {
        expect(buildEmailChangedNotice({ appUrl }).subject).toBe('Your Grid Squirrel email was changed');
    });

    it('points people to support and never contains an address other than support', () => {
        const notice = buildEmailChangedNotice({ appUrl });

        expect(notice.text).toContain(SUPPORT_EMAIL);
        expect(notice.text.split(SUPPORT_EMAIL).join('')).not.toContain('@');
        expect(notice.html.split(SUPPORT_EMAIL).join('')).not.toContain('@');
    });
});

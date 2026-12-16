import { SUPPORT_EMAIL } from '@/lib/brand';
import type { ChallengePurpose } from './email-challenge-repo';

export interface ChallengeEmail {
    subject: string;
    text: string;
    html: string;
}

const COPY: Record<ChallengePurpose, { noun: string; action: string }> = {
    sign_in: {
        noun: 'sign-in code',
        action: 'Open this link to sign in, or enter the code where you asked for it.',
    },
    email_change: {
        noun: 'confirmation code',
        action: 'Open this link to confirm your new email address, or enter the code where you started the change.',
    },
};

const EXPIRY = 'This code and link expire in 15 minutes. If you did not ask for this, you can ignore this email.';

/**
 * The sign-in or email-change message. The plain part comes first because code autofill reads it:
 * the code sentence opens it, and the `@<host> #<code>` line closes it (Apple's one-time-code format).
 * The HTML repeats the same lines as paragraphs.
 */
export function buildChallengeEmail(input: {
    purpose: ChallengePurpose;
    code: string;
    link: string;
    rpHost: string;
}): ChallengeEmail {
    const { noun, action } = COPY[input.purpose];
    const opening = `Your Grid Squirrel ${noun} is ${input.code}.`;
    // SPIKE (web code autofill): SPIKE_EMAIL_CODE_BOUND_LINE=off drops the bound line to compare Safari behaviour.
    const boundLine = process.env.SPIKE_EMAIL_CODE_BOUND_LINE !== 'off';
    const closing = boundLine ? `@${input.rpHost} #${input.code}` : '';

    const text = [opening, '', action, input.link, '', EXPIRY, ...(boundLine ? ['', closing] : [])].join('\n');
    const html = [
        `<p>${escapeHtml(opening)}</p>`,
        `<p>${escapeHtml(action)}</p>`,
        `<p><a href="${escapeHtml(input.link)}">${escapeHtml(input.link)}</a></p>`,
        `<p>${escapeHtml(EXPIRY)}</p>`,
        ...(boundLine ? [`<p>${escapeHtml(closing)}</p>`] : []),
    ].join('\n');

    return { subject: `Your Grid Squirrel ${noun} is ${input.code}`, text, html };
}

/**
 * Sent to the address being replaced. It never names the new address: the owner of the old
 * address may not be the person who asked for the change.
 */
export function buildEmailChangedNotice(input: { appUrl: string }): ChallengeEmail {
    const lines = [
        'Your Grid Squirrel sign-in email was changed.',
        '',
        'If you made this change, you can ignore this email.',
        `If you did not, write to ${SUPPORT_EMAIL} as soon as you can.`,
        '',
        input.appUrl,
    ];
    return securityNotice('Your Grid Squirrel email was changed', lines);
}

export function buildPasskeyAddedNotice(origin: string): ChallengeEmail {
    const subject = 'A passkey was added to your Grid Squirrel account';
    return securityNotice(subject, [
        subject + '.',
        '',
        'If you added it, you can ignore this email.',
        'If you didn’t, remove the unfamiliar passkey from your account right away.',
        origin + '/account',
        '',
        `If you need help, write to ${SUPPORT_EMAIL}.`,
    ]);
}

function securityNotice(subject: string, lines: string[]): ChallengeEmail {
    const html = lines
        .filter((line) => line !== '')
        .map((line) => `<p>${escapeHtml(line)}</p>`)
        .join('\n');

    return {
        subject,
        text: lines.join('\n'),
        html,
    };
}

function escapeHtml(value: string): string {
    return value
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;')
        .replaceAll('"', '&quot;')
        .replaceAll("'", '&#39;');
}

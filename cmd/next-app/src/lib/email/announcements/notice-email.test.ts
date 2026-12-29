import { describe, expect, it } from 'vitest';
import { legacyNotices } from './legacy-reconnect';
import { buildNoticeEmail, RESEND_UNSUBSCRIBE_URL, type Notice } from './notice-email';

const origin = 'https://example.org';
const invitation: Notice = {
    kind: 'home_invitation',
    subject: 'An invitation',
    preview: 'Open <this>',
    heading: 'Join A & B',
    paragraphs: ['<script>alert(1)</script>', 'Second paragraph'],
    action: { label: 'Review & join', path: '/invite?a=1&b=2' },
    footer: 'Ignore if unexpected.',
};

describe('notice email', () => {
    it('keeps personalized copy and the action in both parts, escaping HTML only', () => {
        const { subject, html, text } = buildNoticeEmail(origin, invitation);
        expect(subject).toBe(invitation.subject);
        expect(html).toContain('https://example.org/brand/frankie-mail.jpg');
        expect(html).toContain('Open &lt;this&gt;');
        expect(html).toContain('Join A &amp; B');
        expect(html).not.toContain('<script>');
        expect(html).toContain('href="https://example.org/invite?a=1&amp;b=2"');
        expect(text).toContain('Review & join: https://example.org/invite?a=1&b=2');
        expect(text).toContain(invitation.paragraphs.join('\n\n'));
        expect(html).not.toContain('Unsubscribe');
    });

    it('supports announcements with no button and a recipient-specific opt-out', () => {
        const { html, text } = buildNoticeEmail(origin, {
            ...invitation, kind: 'site_announcement', action: undefined, unsubscribeUrl: 'https://example.org/out',
        });
        expect(html).toContain('frankie-announcement.jpg');
        expect(html).not.toContain('Review');
        expect(html).toContain('href="https://example.org/out"');
        expect(text).toContain('Unsubscribe: https://example.org/out');
    });

    it.each(['javascript:alert(1)', '//elsewhere.test', 'https://user@example.org'])('rejects action %s', path => {
        expect(() => buildNoticeEmail(origin, { ...invitation, action: { label: 'Open', path } })).toThrow();
    });

    it('rejects unsafe origins, unsubscribe links and multiline subjects', () => {
        expect(() => buildNoticeEmail('http://example.org', invitation)).toThrow();
        expect(() => buildNoticeEmail(origin, { ...invitation, unsubscribeUrl: 'data:text/html,test' })).toThrow();
        expect(() => buildNoticeEmail(origin, { ...invitation, subject: 'Hi\nBcc: test' })).toThrow();
    });

    it('numbers steps before the button and puts closing paragraphs after it, in both parts', () => {
        const { html, text } = buildNoticeEmail(origin, {
            ...invitation, steps: { heading: 'To join', items: ['Sign in & wait', 'Choose <a home>'] }, closing: ['Not now? Ignore this.'],
        });
        expect(text).toContain('To join\n1. Sign in & wait\n2. Choose <a home>\n\nReview & join: ');
        expect(text.indexOf('Not now?')).toBeGreaterThan(text.indexOf('Review & join: '));
        expect(html).toMatch(/<ol [^>]*><li [^>]*>Sign in &amp; wait<\/li><li [^>]*>Choose &lt;a home&gt;<\/li><\/ol>/);
        expect(html.indexOf('</ol>')).toBeLessThan(html.indexOf('Review &amp; join</a>'));
        expect(html.indexOf('Not now?')).toBeGreaterThan(html.indexOf('Review &amp; join</a>'));
    });

    it('accepts only the exact Resend placeholder in place of an unsubscribe URL', () => {
        const { html, text } = buildNoticeEmail(origin, { ...invitation, unsubscribeUrl: RESEND_UNSUBSCRIBE_URL });
        expect(html).toContain('href="{{{RESEND_UNSUBSCRIBE_URL}}}"');
        expect(text).toContain('Unsubscribe: {{{RESEND_UNSUBSCRIBE_URL}}}');
        expect(() => buildNoticeEmail(origin, { ...invitation, unsubscribeUrl: '{{{contact.email}}}' })).toThrow();
    });
});

describe('legacy reconnect notices', () => {
    const app = 'https://gridsquirrel.app';
    it.each([
        ['legacy_trmnl', '/trmnl/recover', 3],
        ['legacy_other', '/continue?to=%2F', 2],
    ] as const)('%s names the old brand first and links to the return path', (name, path, steps) => {
        const notice = legacyNotices[name];
        const { subject, html, text, banner } = buildNoticeEmail(app, notice);
        expect(subject).toMatch(/^PWUsage: /);
        expect(text.startsWith('PWUsage is now Grid Squirrel\n\n')).toBe(true);
        expect(banner).toBe('pwusage-to-grid-squirrel.jpg');
        expect(html).toContain(`href="${app}${path}"`);
        expect(notice.steps?.items).toHaveLength(steps);
        expect(text).toContain('Tesla will ask you to allow Grid Squirrel.');
        expect(text).toContain('Unsubscribe: {{{RESEND_UNSUBSCRIBE_URL}}}');
    });

    it('mentions TRMNL only to people who had a display', () => {
        expect(JSON.stringify(legacyNotices.legacy_other)).not.toMatch(/TRMNL|display/i);
    });
});

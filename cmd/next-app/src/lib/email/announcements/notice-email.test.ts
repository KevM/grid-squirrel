import { describe, expect, it } from 'vitest';
import { buildNoticeEmail, type Notice } from './notice-email';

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
        // Only a broadcast fills this in, and a typed notice is sent directly.
        expect(() => buildNoticeEmail(origin, { ...invitation, unsubscribeUrl: '{{{RESEND_UNSUBSCRIBE_URL}}}' })).toThrow();
        expect(() => buildNoticeEmail(origin, { ...invitation, subject: 'Hi\nBcc: test' })).toThrow();
    });
});

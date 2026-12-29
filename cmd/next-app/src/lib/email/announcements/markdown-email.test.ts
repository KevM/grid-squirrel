import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildMarkdownEmail } from './markdown-email';

const origin = 'https://example.org';
const email = (body: string, header = '') => `---
subject: News: a new bill view
preview: See <this>
banner: mail
label: Grid Squirrel news
footer: You have an account.
${header}---

# Your bill & more

${body}
`;
const build = (body: string, header?: string) => buildMarkdownEmail(origin, email(body, header));

describe('markdown email', () => {
    it('keeps the header fields, and always adds a broadcast unsubscribe link', () => {
        const { subject, sender, banner, html, text } = build('Hello.');
        expect(subject).toBe('News: a new bill view');
        expect(sender).toBe('Grid Squirrel');
        expect(banner).toBe('frankie-mail.jpg');
        expect(html).toContain('See &lt;this&gt;');
        expect(html).toContain('Your bill &amp; more</h1>');
        expect(html).toContain('href="{{{RESEND_UNSUBSCRIBE_URL}}}"');
        expect(text).toContain('Unsubscribe: {{{RESEND_UNSUBSCRIBE_URL}}}');
        expect(build('Hi.', 'sender: Grid Squirrel (formerly PWUsage)\n').sender).toBe('Grid Squirrel (formerly PWUsage)');
    });

    it('turns a link titled "button" on its own line into a button, wherever it is', () => {
        const { html, text } = build('Before.\n\n[View my bill](/history?a=1&b=2 "button")\n\nAfter.');
        expect(html).toMatch(/<td bgcolor="#311364"[^>]*>\s*<a href="https:\/\/example.org\/history\?a=1&amp;b=2"[^>]*>View my bill<\/a>/);
        expect(text).toContain('Before.\n\nView my bill: https://example.org/history?a=1&b=2\n\nAfter.');
        expect(() => build('See [my bill](/history "button") now.')).toThrow(/own line/);
        expect(() => build('[My bill](/history "Button")')).toThrow(/title/);
    });

    it('renders subheadings, lists, emphasis and inline links in both parts', () => {
        const { html, text } = build('## Steps\n\n1. Sign **in**\n2. Read [the *guide*](https://docs.example.com/a)\n\n- One\n- Two\n\nWrite to [us](mailto:help@example.org).');
        expect(html).toMatch(/<h2 [^>]*>Steps<\/h2>/);
        expect(html).toMatch(/<ol [^>]*><li [^>]*>Sign <strong>in<\/strong><\/li>/);
        expect(html).toMatch(/<a [^>]*href="https:\/\/docs.example.com\/a">the <em>guide<\/em><\/a>/);
        expect(html).toMatch(/<ul [^>]*>/);
        expect(text).toContain('Steps\n\n1. Sign in\n2. Read the guide (https://docs.example.com/a)\n\n- One\n- Two\n\nWrite to us (help@example.org).');
    });

    it.each([
        ['raw HTML', 'Hi <b>there</b>'], ['a script', '<script>alert(1)</script>'], ['an image', '![x](https://a.example/x.png)'],
        ['a table', '| a | b |\n| - | - |\n| 1 | 2 |'], ['code', '`x`'], ['a quote', '> x'], ['a second title', '# Again'],
        ['a nested list', '- a\n  - b'], ['a loose list', '- a\n\n- b'], ['an http link', '[x](http://example.org)'], ['a script link', '[x](javascript:alert(1))'],
        ['a protocol-relative link', '[x](//elsewhere.test)'], ['link credentials', '[x](https://u@example.org)'],
        ['a placeholder', 'Hi {{name}}'], ['an unfinished note', 'TODO finish this'],
    ])('rejects %s', (_name, body) => {
        expect(() => build(body)).toThrow();
    });

    it.each([
        ['an unknown field', 'subjct: x\n'], ['a repeated field', 'label: x\n'], ['an unsafe sender', 'sender: Me <a@example.org>\n'],
    ])('rejects %s', (_name, header) => {
        expect(() => build('Hi.', header)).toThrow();
    });

    it('rejects a missing header, field, title or body and an unknown banner', () => {
        const valid = email('Hi.');
        expect(() => buildMarkdownEmail(origin, '# Hi')).toThrow(/header/);
        expect(() => buildMarkdownEmail(origin, valid.replace(/preview: .*\n/, ''))).toThrow(/preview/);
        expect(() => buildMarkdownEmail(origin, valid.replace('# Your bill & more', ''))).toThrow(/title/);
        expect(() => build('')).toThrow(/body/);
        expect(() => buildMarkdownEmail(origin, valid.replace('banner: mail', 'banner: toString'))).toThrow(/banner/);
        expect(() => buildMarkdownEmail('http://example.org', valid)).toThrow();
    });
});

describe('emails folder', () => {
    const folder = join(process.cwd(), 'emails');
    const read = (name: string) => readFileSync(join(folder, `${name}.md`), 'utf8');
    it.each(readdirSync(folder).filter(f => f.endsWith('.md') && f !== 'README.md'))('%s builds', file => {
        const { banner } = buildMarkdownEmail('https://gridsquirrel.app', readFileSync(join(folder, file), 'utf8'));
        expect(readFileSync(join(process.cwd(), 'public/brand', banner)).length).toBeGreaterThan(0);
    });

    it.each([['legacy-trmnl', '/sign-in?callback=%2Ftrmnl%2Frecover'], ['legacy-other', '/sign-in?callback=%2F']])('%s leads with the old name and the return path', (name, path) => {
        const { subject, text, html } = buildMarkdownEmail('https://gridsquirrel.app', read(name));
        expect(subject).toMatch(/^PWUsage: /);
        expect(text.startsWith('PWUsage is now Grid Squirrel\n\n')).toBe(true);
        expect(html).toContain(`href="https://gridsquirrel.app${path}"`);
    });

    it('mentions TRMNL only to people who had a display', () => {
        expect(read('legacy-other')).not.toMatch(/TRMNL|display/i);
    });
});

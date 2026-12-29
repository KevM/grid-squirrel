import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { findLegacyBrandStrings } from '../../legacy-brand-scan';
import { checkEmailNames, emailNames, readEmail } from './email-files';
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
        ['an escaped placeholder', '\\{\\{\\{NAME\\}\\}\\}'], ['a split note', '**TO**DO'], ['a lowercase note', 'tbd'],
        ['a placeholder in a link', '[x](/homes/{{HOME_ID}})'], ['a placeholder in a button', '[Go](/homes/{{HOME_ID}} "button")'],
        ['an escaped placeholder in a link', '[x](/homes/\\{\\{ID\\}\\})'], ['an encoded placeholder in a link', '[x](/homes/%7B%7BID%7D%7D)'],
        ['a placeholder in an https link', '[x](https://example.org/{{ID}})'], ['a note split by a link', '[TO](/a)DO'], ['a note in a link', '[x](/TODO)'],
        ['a link broken by a space', '[x](/a b)'], ['a button around a link', '[See [x](/a)](/y "button")'],
        ['a tab that hides another host', '[x](</\t/user:pass@elsewhere.test>)'], ['a backslash host', '[x](</\\elsewhere.test>)'],
        ['a link in a link', '[See <https://docs.example.org>](/history)'], ['a deeper link in a link', '[See **<https://docs.example.org>**](/history)'],
        ['a link in a button', '[See <https://docs.example.org>](/history "button")'],
        ['a named entity', 'A &amp; B'], ['a numeric entity', 'A &#38; B'], ['an entity in a link', '[x](/history?a=1&amp;b=2)'],
        ['two mail addresses', '[x](mailto:a,b@example.org)'], ['encoded line breaks in mail', '[x](mailto:a%0d%0a@example.org)'], ['two dots in mail', '[x](mailto:a..b@example.org)'], ['a mail host starting with a hyphen', '[x](mailto:a@-bad.org)'], ['a mail fragment', '[x](mailto:a@example.org#x)'],
        ['bold in a button', '[**Go** now](/a "button")'], ['a line break in a button', '[Go  \nnow](/a "button")'], ['a line break in a list', '- a  \n  b'],
        ['a third-level heading', '### Hi'], ['strikethrough', '~~x~~'], ['a rule', 'a\n\n---\n\nb'], ['a link definition', '[x][1]\n\n[1]: https://example.org'],
        ['a bare http address', 'See www.example.org'],
        ['an empty link', '[](/history)'], ['an empty button', '[](/history "button")'], ['an empty link title', '[x](/history "")'],
        ['an empty subheading', '##\n\nHi'], ['an empty list item', '- a\n-\n- b'],
    ])('rejects %s', (_name, body) => {
        expect(() => build(body)).toThrow();
    });

    it('keeps valid variations: encoded slashes, uppercase mailto, a list from 0 and spaces after a button', () => {
        expect(build('[x](/a%2F%2Fb)').html).toContain('href="https://example.org/a%2F%2Fb"');
        expect(build('[us](MAILTO:help@example.org)').text).toContain('us (help@example.org)');
        const list = build('0. First\n1. Second');
        expect(list.html).toContain('<ol start="0"');
        expect(list.text).toContain('0. First\n1. Second');
        expect(build('[Go](/a "button")  ').text).toContain('Go: https://example.org/a');
    });

    it.each(['#', '# [Go](/here)', '# **Bold**'])('rejects the title %s, which is shown as plain text', title => {
        expect(() => buildMarkdownEmail(origin, email('Hi.').replace('# Your bill & more', title))).toThrow(/title/);
    });

    it('keeps plain text matching the HTML for wrapped lines, bare addresses and mail buttons', () => {
        const wrapped = build('One\ntwo.\n\n- Three\n  four\n\nFive  \nsix.').text;
        expect(wrapped).toContain('One two.\n\n- Three four\n\nFive\nsix.');
        expect(build('Visit https://example.org today.').text).toContain('Visit https://example.org today.');
        expect(build('Write to help@example.org.').text).toContain('Write to help@example.org.');
        expect(build('[Email us](mailto:help@example.org "button")').text).toContain('Email us: help@example.org');
        expect(build('A \\*star\\*').text).toContain('A *star*');
    });

    it('keeps a destination that differs from its label, apart from the slash after a bare address', () => {
        expect(build('[https://example.org/foo](https://example.org/foo/)').text).toContain('https://example.org/foo (https://example.org/foo/)');
    });

    it('allows ampersands in names and apostrophes in addresses', () => {
        expect(build('We use PG&E; ask us. AT&T too.').text).toContain('We use PG&E; ask us. AT&T too.');
        expect(build("[us](mailto:o'hara@example.org)").text).toContain("us (o'hara@example.org)");
    });

    it('looks for unfinished notes and broken links in each line on its own', () => {
        expect(build('- Where to\n- Do more').text).toContain('- Where to\n- Do more');
        expect(build('Where to  \nDo more').text).toContain('Where to\nDo more');
        expect(build('- Option A [beta]\n- (optional) Option B').text).toContain('[beta]\n- (optional)');
        expect(build('See note [1]  \n(updated today)').text).toContain('[1]\n(updated today)');
        expect(() => build('- Read [TO](/a)DO\n- Next')).toThrow(/unfinished/);
    });

    it.each(['subject', 'preview', 'label', 'footer'])('rejects a placeholder in the %s', name => {
        expect(() => buildMarkdownEmail(origin, email('Hi.').replace(new RegExp(`^${name}: .*`, 'm'), `${name}: Hi {{NAME}}`))).toThrow(/placeholder/);
    });

    it('sets the styles Outlook would otherwise replace', () => {
        const { html } = build('## Steps\n\n1. One');
        expect(html).toMatch(/<h2 style="[^"]*font-weight:bold;color:#030b2a"/);
        expect(html).toMatch(/<ol style="margin:6px 0 0 24px;padding:0"/);
    });

    it('accepts Windows line endings', () => {
        expect(buildMarkdownEmail(origin, email('Hi.').replace(/\n/g, '\r\n')).subject).toBe('News: a new bill view');
    });

    it('has exactly one placeholder in each part', () => {
        const { html, text } = build('Hi.');
        for (const part of [html, text]) expect(part.match(/\{\{/g)).toHaveLength(1);
    });

    it.each([
        ['an unknown field', 'subjct: x\n'], ['a repeated field', 'label: x\n'], ['an unsafe sender', 'sender: Me <a@example.org>\n'],
        ['a sender with a separator', 'sender: Me, You\n'], ['a sender with a control character', 'sender: Me\u0007\n'], ['an empty field', 'sender:\n'],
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
    const legacy = ['legacy-trmnl', 'legacy-other'];
    it.each(emailNames())('%s builds', name => {
        const { banner } = buildMarkdownEmail('https://gridsquirrel.app', readEmail(name));
        expect(readFileSync(join(process.cwd(), 'public/brand', banner)).length).toBeGreaterThan(0);
    });

    it.each([['legacy-trmnl', '/sign-in?callback=%2Ftrmnl%2Frecover'], ['legacy-other', '/sign-in?callback=%2F']])('%s leads with the old name and the return path', (name, path) => {
        const { subject, text, html } = buildMarkdownEmail('https://gridsquirrel.app', readEmail(name));
        expect(subject).toMatch(/^PWUsage: /);
        expect(text.startsWith('PWUsage is now Grid Squirrel\n\n')).toBe(true);
        expect(html).toContain(`href="https://gridsquirrel.app${path}"`);
    });

    it('mentions TRMNL only to people who had a display', () => {
        expect(readEmail('legacy-other')).not.toMatch(/TRMNL|display/i);
    });

    it('uses the old name only in the reconnect notices', () => {
        for (const name of emailNames().filter(n => !legacy.includes(n))) {
            expect(findLegacyBrandStrings(JSON.stringify(readEmail(name)), `${name}.ts`), name).toEqual([]);
        }
    });

    it('rejects file names the test command could not send or would confuse with a sample', () => {
        expect(checkEmailNames(['new-update'])).toEqual(['new-update']);
        for (const name of ['maintenance', 'new_update', 'New', '../README']) expect(() => checkEmailNames([name])).toThrow(/name/);
    });
});

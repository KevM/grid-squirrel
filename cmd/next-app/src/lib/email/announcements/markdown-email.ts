import { marked, type Token, type Tokens } from 'marked';
import { BRAND_NAME } from '../../brand';
import { escapeHtml } from '../../escape-html';
import { buttonHtml, httpsUrl, paragraphHtml, RESEND_UNSUBSCRIBE_URL, renderEmail } from './email-layout';

const banners = new Map([
    ['announcement', 'frankie-announcement.jpg'],
    ['mail', 'frankie-mail.jpg'],
    ['rename', 'pwusage-to-grid-squirrel.jpg'],
]);
const required = ['subject', 'preview', 'banner', 'label', 'footer'];
const optional = ['sender'];
const BUTTON = 'button';

interface Part { html: string; text: string }

function parseHeader(source: string): { fields: Map<string, string>; body: string } {
    const match = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(source.replace(/\r\n/g, '\n'));
    if (!match) throw new Error('Expected a header between --- lines');
    const fields = new Map<string, string>();
    for (const line of match[1].split('\n').filter(l => l.trim())) {
        // Only the first colon separates, so a subject can contain one.
        const field = /^([a-z]+):\s*(.*?)\s*$/.exec(line);
        if (!field || ![...required, ...optional].includes(field[1])) throw new Error(`Unknown header line: ${line}`);
        if (fields.has(field[1])) throw new Error(`Repeated header field: ${field[1]}`);
        if (!field[2]) throw new Error(`Empty header field: ${field[1]}`);
        fields.set(field[1], field[2]);
    }
    for (const name of required) if (!fields.has(name)) throw new Error(`Missing header field: ${name}`);
    return { fields, body: match[2] };
}

/**
 * Refuses placeholders, draft notes and broken links. No single form of the copy shows them all: Markdown can
 * split or escape them, and URL parsing encodes them. So this runs on the source, on each link before it is
 * parsed as a URL, and on both rendered parts.
 */
function assertFinished(copy: string) {
    if (/\{\{|\}\}|(?:%7b){2}|(?:%7d){2}|\b(?:todo|tbd)\b/i.test(copy)) throw new Error('Remove placeholders and unfinished notes');
}

/** An app path, an HTTPS URL or a mailto link. */
function resolveLink(href: string, origin: string): string {
    assertFinished(href);
    // One plain address: no list, header fields or encoded characters.
    if (/^mailto:[a-z0-9_'+-]+(?:\.[a-z0-9_'+-]+)*@(?:[a-z0-9]+(?:-+[a-z0-9]+)*\.)+[a-z0-9]+(?:-+[a-z0-9]+)*$/i.test(href)) return href.replace(/^mailto:/i, 'mailto:');
    // URL parsing drops tabs and reads a backslash as a slash, which can turn a path into another host.
    if (/[\s\\]|\p{Cc}/u.test(href)) throw new Error(`Links can't contain spaces, backslashes or control characters: ${href}`);
    if (href.startsWith('/')) {
        const url = httpsUrl(new URL(href, origin).href);
        if (url.origin !== origin) throw new Error(`Expected a path on the app: ${href}`);
        return url.href;
    }
    if (!/^https:\/\//i.test(href)) throw new Error(`Links need an app path, https or mailto: ${href}`);
    return httpsUrl(href).href;
}

/** How a link destination reads in plain text. */
const linkText = (href: string) => href.replace(/^mailto:/, '');

function join(parts: Part[], separator = ''): Part {
    return { html: parts.map(p => p.html).join(separator), text: parts.map(p => p.text).join(separator) };
}

const inlines = (tokens: Token[] | undefined, origin: string, inLink = false) =>
    join((tokens ?? []).map(t => inline(t, origin, inLink)));

/** Inline content that has to show something: a heading, list item, link or button. */
function visible(tokens: Token[] | undefined, origin: string, raw: string, inLink = false): Part {
    const shown = inlines(tokens, origin, inLink);
    if (!shown.text.trim()) throw new Error(`Missing text: ${raw.trim()}`);
    return shown;
}

/** Titles and buttons are shown as plain text, so formatting there would be lost. */
function plainText(tokens: Token[] | undefined, raw: string): string {
    if (tokens?.some(t => t.type !== 'text' && t.type !== 'escape')) {
        throw new Error(`A title or button needs plain text, without links or formatting: ${raw.trim()}`);
    }
    return visible(tokens, '', raw).text;
}

const part = (text: string): Part => ({ html: escapeHtml(text), text });

function inline(token: Token, origin: string, inLink: boolean): Part {
    switch (token.type) {
        case 'text':
            if (token.tokens) return inlines(token.tokens, origin, inLink);
            // A single line break in the source is only wrapping.
            return part(token.text.replace(/\s*\n\s*/g, ' '));
        case 'escape': return part(token.text);
        case 'br': return { html: '<br>', text: '\n' };
        case 'strong': case 'em': {
            const inner = inlines(token.tokens, origin, inLink);
            return { html: `<${token.type}>${inner.html}</${token.type}>`, text: inner.text };
        }
        case 'link': {
            if (inLink) throw new Error(`A link can't contain another link: ${token.raw}`);
            if (token.title === BUTTON) throw new Error(`Put the button on its own line: ${token.raw}`);
            // Marked reports an empty title as no title.
            if (token.title || /\s(?:""|''|\(\))\s*\)$/.test(token.raw)) throw new Error(`The only link title is "${BUTTON}": ${token.raw}`);
            const href = resolveLink(token.href, origin);
            const inner = visible(token.tokens, origin, token.raw, true);
            const target = linkText(href);
            return {
                html: `<a style="color:#311364" href="${escapeHtml(href)}">${inner.html}</a>`,
                text: target === inner.text || (/^https:\/\/[^/]+$/.test(inner.text) && target === `${inner.text}/`) ? inner.text : `${inner.text} (${target})`,
            };
        }
        default: throw new Error(`Not supported in an email: ${token.raw.trim()}`);
    }
}

function list(token: Tokens.List, origin: string): Part {
    const first = token.ordered ? Number(token.start) : 1;
    const items = token.items.map(item => {
        if (item.task || item.loose || item.tokens.some(t => t.type !== 'text')) {
            throw new Error(`Lists need one line per item: ${item.raw.trim()}`);
        }
        const line = visible(item.tokens, origin, item.raw);
        if (line.text.includes('\n')) throw new Error(`Lists need one line per item: ${item.raw.trim()}`);
        return line;
    });
    const tag = token.ordered ? 'ol' : 'ul';
    const start = token.ordered && first !== 1 ? ` start="${first}"` : '';
    return {
        html: `<${tag}${start} style="margin:6px 0 0 24px;padding:0">${items.map(i => `<li style="margin-top:6px">${i.html}</li>`).join('')}</${tag}>`,
        text: items.map((item, i) => `${token.ordered ? `${first + i}.` : '-'} ${item.text}`).join('\n'),
    };
}

function block(token: Token, origin: string): Part {
    if (token.type === 'heading' && token.depth === 2) {
        const { html, text } = visible(token.tokens, origin, token.raw);
        return { html: `<h2 style="margin:22px 0 0;font-size:16px;line-height:25px;font-weight:bold;color:#030b2a">${html}</h2>`, text };
    }
    if (token.type === 'list') return list(token as Tokens.List, origin);
    if (token.type === 'paragraph') {
        const tokens = (token.tokens ?? []).filter(t => t.type !== 'text' || t.raw.trim());
        const [only] = tokens;
        if (tokens.length === 1 && only.type === 'link' && only.title === BUTTON) {
            const href = resolveLink(only.href, origin);
            const label = plainText(only.tokens, only.raw);
            return { html: buttonHtml(label, href), text: `${label}: ${linkText(href)}` };
        }
        const { html, text } = inlines(token.tokens, origin);
        return { html: paragraphHtml(html), text };
    }
    throw new Error(`Not supported in an email: ${token.raw.trim()}`);
}

/** Builds a broadcast from a file in `emails/`. Anything the format doesn't cover throws. */
export function buildMarkdownEmail(appUrl: string, source: string, unsubscribeUrl = RESEND_UNSUBSCRIBE_URL) {
    assertFinished(source);
    // Entities would show as typed, and change a link's parameters. No entity has a one-letter name, so PG&E; is fine.
    const entity = /&(?:#\d+|#x[\da-f]+|[a-z][a-z\d]+);/i.exec(source);
    if (entity) throw new Error(`Type the character instead of ${entity[0]}`);
    const { fields, body } = parseHeader(source);
    const field = (name: string) => fields.get(name) ?? '';
    const banner = banners.get(field('banner'));
    if (!banner) throw new Error(`Unknown banner. Use ${[...banners.keys()].join(', ')}`);
    const sender = fields.get('sender') ?? BRAND_NAME;
    if (/[<>"@,;:\\[\]]|\p{Cc}/u.test(sender)) throw new Error('The sender is a plain name, not an address');

    const origin = httpsUrl(appUrl).origin;
    const [title, ...rest] = marked.lexer(body, { gfm: true }).filter(t => t.type !== 'space');
    if (title?.type !== 'heading' || title.depth !== 1) throw new Error('Start with one # title');
    if (!rest.length) throw new Error('The body is empty');
    const heading = plainText(title.tokens, `title ${title.raw}`);
    const content = join(rest.map(t => block(t, origin)), '\n\n');
    // Inline tags can split a word. Every other tag ends a line.
    const shown = content.html.replace(/<\/?(?:a|em|strong)\b[^>]*>/g, '').replace(/<[^>]*>/g, '\n');
    for (const copy of [heading, content.text, shown]) {
        assertFinished(copy);
        // Marked shows a link it can't read, such as one with a space in its address, as typed.
        if (copy.includes('](')) throw new Error(`Fix the broken link: ${copy.split('\n').find(line => line.includes(']('))}`);
    }
    const label = field('label');
    return {
        sender,
        ...renderEmail(appUrl, {
            subject: field('subject'),
            preview: field('preview'),
            heading,
            footer: field('footer'),
            label: {
                text: label,
                html: `<p style="margin:0 0 12px;color:#7020b9;font-size:17px;line-height:24px;font-weight:bold">${escapeHtml(label)}</p>`,
            },
            content,
            banner,
            unsubscribeUrl,
        }),
    };
}

import { marked, type Token, type Tokens } from 'marked';
import { BRAND_NAME } from '../../brand';
import { escapeHtml } from '../escape-html';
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

/** An app path, an HTTPS URL or a mailto link. */
function resolveLink(href: string, origin: string): string {
    if (/^mailto:[^\s?@]+@[^\s?@]+$/.test(href)) return href;
    if (/^\/(?![/\\])/.test(href)) return new URL(href, origin).href;
    if (!/^https:\/\//i.test(href)) throw new Error(`Links need an app path or https: ${href}`);
    return httpsUrl(href).href;
}

function join(parts: Part[], separator = ''): Part {
    return { html: parts.map(p => p.html).join(separator), text: parts.map(p => p.text).join(separator) };
}

const plain = (tokens: Token[] | undefined, origin: string) => join((tokens ?? []).map(t => inline(t, origin)));

function inline(token: Token, origin: string): Part {
    switch (token.type) {
        case 'text':
            if (token.tokens) return plain(token.tokens, origin);
            return { html: escapeHtml(token.text), text: token.text };
        case 'escape': return { html: escapeHtml(token.text), text: token.text };
        case 'br': return { html: '<br>', text: '\n' };
        case 'strong': case 'em': {
            const inner = plain(token.tokens, origin);
            return { html: `<${token.type}>${inner.html}</${token.type}>`, text: inner.text };
        }
        case 'link': {
            if (token.title === BUTTON) throw new Error(`Put the button on its own line: ${token.raw}`);
            if (token.title) throw new Error(`The only link title is "${BUTTON}": ${token.raw}`);
            const href = resolveLink(token.href, origin);
            const inner = plain(token.tokens, origin);
            const target = href.replace(/^mailto:/, '');
            return {
                html: `<a style="color:#311364" href="${escapeHtml(href)}">${inner.html}</a>`,
                text: inner.text === target ? target : `${inner.text} (${target})`,
            };
        }
        default: throw new Error(`Not supported in an email: ${token.raw.trim()}`);
    }
}

function list(token: Tokens.List, origin: string): Part {
    const first = Number(token.start) || 1;
    const items = token.items.map(item => {
        if (item.task || item.loose || item.tokens.some(t => t.type !== 'text')) {
            throw new Error(`Lists need one line per item: ${item.raw.trim()}`);
        }
        return plain(item.tokens, origin);
    });
    const tag = token.ordered ? 'ol' : 'ul';
    const start = token.ordered && first !== 1 ? ` start="${first}"` : '';
    return {
        html: `<${tag}${start} style="margin:6px 0 0;padding-left:24px">${items.map(i => `<li style="margin-top:6px">${i.html}</li>`).join('')}</${tag}>`,
        text: items.map((item, i) => `${token.ordered ? `${first + i}.` : '-'} ${item.text}`).join('\n'),
    };
}

function block(token: Token, origin: string): Part {
    if (token.type === 'heading' && token.depth === 2) {
        const { html, text } = plain(token.tokens, origin);
        return { html: `<h2 style="margin:22px 0 0;font-size:16px;line-height:25px">${html}</h2>`, text };
    }
    if (token.type === 'list') return list(token as Tokens.List, origin);
    if (token.type === 'paragraph') {
        const only = token.tokens?.length === 1 ? token.tokens[0] : undefined;
        if (only?.type === 'link' && only.title === BUTTON) {
            const href = resolveLink(only.href, origin);
            const label = plain(only.tokens, origin).text;
            return { html: buttonHtml(label, href), text: `${label}: ${href}` };
        }
        const { html, text } = plain(token.tokens, origin);
        return { html: paragraphHtml(html), text };
    }
    throw new Error(`Not supported in an email: ${token.raw.trim()}`);
}

/** Builds a broadcast from a file in `emails/`. Anything the format doesn't cover throws. */
export function buildMarkdownEmail(appUrl: string, source: string, unsubscribeUrl = RESEND_UNSUBSCRIBE_URL) {
    if (/\{\{|\b(?:TODO|TBD)\b/.test(source)) throw new Error('Remove placeholders and unfinished notes');
    const { fields, body } = parseHeader(source);
    const field = (name: string) => fields.get(name) ?? '';
    const banner = banners.get(field('banner'));
    if (!banner) throw new Error(`Unknown banner. Use ${[...banners.keys()].join(', ')}`);
    const sender = fields.get('sender') ?? BRAND_NAME;
    if (/[<>"@]/.test(sender)) throw new Error('The sender is a name, not an address');

    const origin = httpsUrl(appUrl).origin;
    const [title, ...rest] = marked.lexer(body, { gfm: true }).filter(t => t.type !== 'space');
    if (title?.type !== 'heading' || title.depth !== 1) throw new Error('Start with one # title');
    if (!rest.length) throw new Error('The body is empty');
    const label = field('label');
    return {
        sender,
        ...renderEmail(appUrl, {
            subject: field('subject'),
            preview: field('preview'),
            heading: plain(title.tokens, origin).text,
            footer: field('footer'),
            label: {
                text: label,
                html: `<p style="margin:0 0 12px;color:#7020b9;font-size:17px;line-height:24px;font-weight:bold">${escapeHtml(label)}</p>`,
            },
            content: join(rest.map(t => block(t, origin)), '\n\n'),
            banner,
            unsubscribeUrl,
        }),
    };
}

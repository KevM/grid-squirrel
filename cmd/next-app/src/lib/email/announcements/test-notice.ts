import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { OutgoingEmail } from '../send-email';
import { examples, origin } from './examples';
import { buildMarkdownEmail } from './markdown-email';
import { buildNoticeEmail } from './notice-email';

export const liveOrigin = 'https://gridsquirrel.app';

/** A sample address, because only a broadcast fills in the real link. */
const sampleUnsubscribe = `${origin}/unsubscribe/sample`;

function build(name: string) {
    const example = examples.find(item => item.kind === name);
    if (example) return { appUrl: origin, note: 'Test email with simulated details. No action is needed.', ...buildNoticeEmail(origin, example) };
    if (!/^[a-z0-9-]+$/.test(name)) throw new Error('Expected a notice type or the name of a file in emails/');
    const source = readFileSync(join(process.cwd(), 'emails', `${name}.md`), 'utf8');
    return { appUrl: liveOrigin, note: 'Test email. Links open the live site.', ...buildMarkdownEmail(liveOrigin, source, sampleUnsubscribe) };
}

export function buildTestNotice(name: string, to: string): OutgoingEmail {
    if (!/^[^\s,;<>@]+@[^\s,;<>@]+\.[^\s,;<>@]+$/.test(to)) throw new Error('Expected one email address');
    const { appUrl, note, subject, text, html, banner } = build(name);
    return {
        category: 'test',
        to,
        subject: `[TEST] ${subject}`,
        text: `${note}\n\n${text}`,
        html: html
            .replace(`${appUrl}/brand/${banner}`, 'cid:frankie')
            .replace('<title>', '<title>[TEST] ')
            .replace('<h1 ', `<p style="margin:0 0 14px;font-size:14px;color:#494363">${note}</p><h1 `),
        inlineImage: {
            filename: banner,
            content: readFileSync(join(process.cwd(), 'public/brand', banner)),
            contentId: 'frankie',
            contentType: 'image/jpeg',
        },
    };
}

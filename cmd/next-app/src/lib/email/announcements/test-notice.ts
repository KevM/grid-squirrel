import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { OutgoingEmail } from '../send-email';
import { examples, origin } from './examples';
import { buildNoticeEmail } from './notice-email';

export function buildTestNotice(kind: string, to: string): OutgoingEmail {
    const example = examples.find(item => item.kind === kind);
    if (!example || !/^[^\s,;<>@]+@[^\s,;<>@]+\.[^\s,;<>@]+$/.test(to)) {
        throw new Error('Expected one known notice type and one email address');
    }
    const { subject, text, html, banner } = buildNoticeEmail(origin, example);
    const note = 'Test email with simulated details. No action is needed.';
    return {
        category: 'test',
        to,
        subject: `[TEST] ${subject}`,
        text: `${note}\n\n${text}`,
        html: html
            .replace(`${origin}/brand/${banner}`, 'cid:frankie')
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

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { OutgoingEmail } from '../send-email';
import { examples, origin } from './examples';
import { legacyNoticeOrigin, legacyNotices } from './legacy-reconnect';
import { buildNoticeEmail, type Notice } from './notice-email';

const legacy: Record<string, Notice> = legacyNotices;

export function buildTestNotice(name: string, to: string): OutgoingEmail {
    const real = Object.hasOwn(legacy, name) ? legacy[name] : undefined;
    const notice = real ?? examples.find(item => item.kind === name);
    if (!notice || !/^[^\s,;<>@]+@[^\s,;<>@]+\.[^\s,;<>@]+$/.test(to)) {
        throw new Error('Expected one known notice type and one email address');
    }
    const appUrl = real ? legacyNoticeOrigin : origin;
    const { subject, text, html, banner } = buildNoticeEmail(appUrl, {
        ...notice,
        // Only a broadcast fills in the real unsubscribe link.
        ...(real && { unsubscribeUrl: `${origin}/unsubscribe/sample` }),
    });
    const note = real ? 'Test email. The button opens the live site.'
        : 'Test email with simulated details. No action is needed.';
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

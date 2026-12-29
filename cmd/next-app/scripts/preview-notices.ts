import 'dotenv/config';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildNoticeEmail } from '../src/lib/email/announcements/notice-email';
import { examples, origin } from '../src/lib/email/announcements/examples';
import { legacyNoticeOrigin, legacyNotices } from '../src/lib/email/announcements/legacy-reconnect';

const directory = mkdtempSync(join(tmpdir(), 'frankie-'));
const brand = pathToFileURL(join(process.cwd(), 'public/brand')).href;
const previews = [
    ...examples.map(notice => ({ name: notice.kind, appUrl: origin, notice })),
    ...Object.entries(legacyNotices).map(([name, notice]) => ({ name, appUrl: legacyNoticeOrigin, notice })),
];
for (const { name, appUrl, notice } of previews) {
    const { html, text } = buildNoticeEmail(appUrl, notice);
    const base = join(directory, name);
    writeFileSync(base + '.html', html.replace(appUrl + '/brand', brand));
    writeFileSync(base + '.txt', text);
}
console.log(directory);

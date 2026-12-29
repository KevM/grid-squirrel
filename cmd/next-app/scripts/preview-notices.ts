import 'dotenv/config';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildNoticeEmail } from '../src/lib/email/announcements/notice-email';
import { examples, origin } from '../src/lib/email/announcements/examples';
import { emailNames, readEmail } from '../src/lib/email/announcements/email-files';
import { buildMarkdownEmail } from '../src/lib/email/announcements/markdown-email';
import { liveOrigin } from '../src/lib/email/announcements/test-notice';

const directory = mkdtempSync(join(tmpdir(), 'frankie-'));
const brand = pathToFileURL(join(process.cwd(), 'public/brand')).href;
function write(name: string, appUrl: string, { html, text }: { html: string; text: string }) {
    writeFileSync(join(directory, `${name}.html`), html.replace(appUrl + '/brand', brand));
    writeFileSync(join(directory, `${name}.txt`), text);
}
for (const example of examples) write(example.kind, origin, buildNoticeEmail(origin, example));
for (const name of emailNames()) write(name, liveOrigin, buildMarkdownEmail(liveOrigin, readEmail(name)));
console.log(directory);

import 'dotenv/config';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildNoticeEmail } from '../src/lib/email/announcements/notice-email';
import { examples, origin } from '../src/lib/email/announcements/examples';

const directory = mkdtempSync(join(tmpdir(), 'frankie-'));
const brand = pathToFileURL(join(process.cwd(), 'public/brand')).href;
for (const example of examples) {
    const { html, text } = buildNoticeEmail(origin, example);
    const base = join(directory, example.kind);
    writeFileSync(base + '.html', html.replace(origin + '/brand', brand));
    writeFileSync(base + '.txt', text);
}
console.log(directory);

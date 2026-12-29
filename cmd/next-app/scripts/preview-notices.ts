import 'dotenv/config';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildNoticeEmail, type Notice } from '../src/lib/email/notice-email';

const origin = 'https://example.org';
const footer = 'You’re receiving this update because you have a Grid Squirrel account.';
const examples: Notice[] = [
    {
        kind: 'site_announcement',
        subject: 'A new way to see your electric bill',
        preview: 'See what you’ve spent so far this billing cycle.',
        heading: 'Your bill, before it arrives',
        paragraphs: [
            'You can now see your estimated bill for the month so far, including what you’ve earned from sending solar power back to the grid.',
            'Open History and choose your current billing cycle to see the breakdown.',
        ],
        action: { label: 'View my estimate', path: '/history' },
        footer,
        unsubscribeUrl: origin + '/unsubscribe/sample',
    },
    {
        kind: 'home_admin',
        subject: 'Cedar House needs a Tesla connection',
        preview: 'Reconnect Tesla to resume updates for everyone at Cedar House.',
        heading: 'Readings have stopped at Cedar House',
        paragraphs: [
            'Grid Squirrel lost its connection to Tesla. Everyone who shares this home can still see past readings.',
            'Reconnect Tesla to bring live readings back.',
        ],
        action: { label: 'Review connection', path: '/account' },
        footer: 'You’re receiving this notice because you’re a Home Admin for Cedar House.',
    },
    {
        kind: 'home_invitation',
        subject: 'Sam invited you to Cedar House',
        preview: 'Review your invitation to share energy readings in Grid Squirrel.',
        heading: 'Join Cedar House',
        paragraphs: [
            'Sam invited you to see how Cedar House uses energy, from the solar panels on the roof to the Powerwall in the garage.',
            'Review the invitation before you join. It expires on January 8 at 5 PM Central time.',
        ],
        action: { label: 'Review invitation', path: '/invite/sample' },
        footer: 'If you don’t recognize Sam or Cedar House, you can ignore this invitation.',
    },
    {
        kind: 'maintenance',
        subject: 'Grid Squirrel maintenance on January 10',
        preview: 'Live readings may pause for up to 15 minutes.',
        heading: 'A short pause in live readings',
        paragraphs: [
            'On January 10, from 2 to 2:15 AM Central time, we’ll be updating Grid Squirrel. You may see older readings during that time.',
            'Your Powerwall will keep running. Readings will update automatically when we finish.',
        ],
        footer,
    },
    {
        kind: 'service_restored',
        subject: 'Grid Squirrel live readings are back',
        preview: 'Maintenance is complete. No action is needed.',
        heading: 'Live readings are back',
        paragraphs: ['We finished maintenance at 2:12 AM Central time. Your dashboard is updating again. You don’t need to reconnect Tesla.'],
        footer,
    },
];

const directory = mkdtempSync(join(tmpdir(), 'frankie-'));
const brand = pathToFileURL(join(process.cwd(), 'public/brand')).href;
for (const example of examples) {
    const { html, text } = buildNoticeEmail(origin, example);
    const base = join(directory, example.kind);
    writeFileSync(base + '.html', html.replace(origin + '/brand', brand));
    writeFileSync(base + '.txt', text);
}
console.log(directory);

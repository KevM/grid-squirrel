import { RESEND_UNSUBSCRIBE_URL, type Notice } from './notice-email';

export const legacyNoticeOrigin = 'https://gridsquirrel.app';

const shared = {
    kind: 'legacy_reconnect',
    footer: 'You’re receiving this one-time notice because you connected a Powerwall to PWUsage, now called Grid Squirrel. We won’t email you about this again.',
    closing: [
        'This is a new setup, so your old readings, rate plan and settings won’t carry over. Grid Squirrel can ask Tesla for past readings once you’re connected.',
        'Not sure this is from us? PWUsage used to be at pwusage.fm.rodeo. You can skip the button and type gridsquirrel.app into your browser instead.',
        'Don’t want to come back? You can ignore this email, or delete your account at gridsquirrel.app/account-delete.',
    ],
    unsubscribeUrl: RESEND_UNSUBSCRIBE_URL,
} as const;

const retired = 'Our connection to your Tesla account stopped working, so we couldn’t get new readings. In late December we retired setups that had lost their connection, including yours. Your Powerwall isn’t affected.';
const signIn = 'Sign in to Grid Squirrel with this email address.';
const connect = 'Connect your Tesla account. Tesla will ask you to allow Grid Squirrel.';

/** One-time notices for accounts retired on December 29, 2026 after their Tesla access stopped working. */
export const legacyNotices = {
    /** Had a paired TRMNL display when the setup was retired. */
    legacy_trmnl: {
        ...shared,
        subject: 'PWUsage: your TRMNL Powerwall display needs to be set up again',
        preview: 'PWUsage is now Grid Squirrel. Reconnect Tesla to bring your display back.',
        heading: 'Your Powerwall display has stopped updating',
        paragraphs: [
            'You used PWUsage, also called Powerwall Usage, to show your Powerwall on a TRMNL display. PWUsage is now Grid Squirrel. It’s the same service with a new name.',
            retired,
        ],
        steps: {
            heading: 'To bring your display back',
            items: [signIn, connect, 'In TRMNL, remove the old plugin, then install Grid Squirrel and choose your home.'],
        },
        action: { label: 'Restore my display', path: '/trmnl/recover' },
    },
    /** Every other retired account. Some once had a display, so this doesn't mention one. */
    legacy_other: {
        ...shared,
        subject: 'PWUsage: reconnect Tesla to see your Powerwall again',
        preview: 'PWUsage is now Grid Squirrel. Your Tesla connection stopped working.',
        heading: 'Your Powerwall readings have stopped',
        paragraphs: [
            'You connected your Powerwall to PWUsage, also called Powerwall Usage. PWUsage is now Grid Squirrel. It’s the same service with a new name.',
            retired,
        ],
        steps: { heading: 'To see your Powerwall again', items: [signIn, connect] },
        action: { label: 'Reconnect my Powerwall', path: '/continue?to=%2F' },
    },
} as const satisfies Record<string, Notice>;

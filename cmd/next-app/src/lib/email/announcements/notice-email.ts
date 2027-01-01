import { BRAND_NAME } from '../../brand';
import { escapeHtml } from '../../escape-html';
import { buttonHtml, httpsUrl, paragraphHtml, renderEmail } from './email-layout';

const labels = {
    site_announcement: 'Site announcement',
    home_admin: 'Home Admin notice',
    home_invitation: 'Home invitation',
    maintenance: 'Scheduled maintenance',
    service_restored: 'Service restored',
};

export interface Notice {
    kind: keyof typeof labels;
    subject: string;
    preview: string;
    heading: string;
    paragraphs: readonly [string, ...string[]];
    action?: { label: string; path: string };
    footer: string;
    unsubscribeUrl?: string;
}

/** Pass the configured app origin. All copy is plain text, including Home names. */
export function buildNoticeEmail(appUrl: string, notice: Notice) {
    const { kind, subject, preview, heading, paragraphs, action, footer, unsubscribeUrl } = notice;
    const origin = httpsUrl(appUrl).origin;
    const link = action && new URL(action.path, origin);
    if (link && (link.origin !== origin || link.username || link.password)) {
        throw new Error('Expected an action on the app origin');
    }
    return renderEmail(appUrl, {
        subject, preview, heading, footer,
        // Sent directly, so it needs a real link and not the broadcast placeholder.
        unsubscribeUrl: unsubscribeUrl && httpsUrl(unsubscribeUrl).href,
        banner: `frankie-${kind === 'site_announcement' ? 'announcement' : 'mail'}.jpg`,
        label: {
            text: `${BRAND_NAME} · ${labels[kind]}`,
            html: `<p style="margin:0 0 12px;color:#7020b9;font-size:13px;line-height:20px;font-weight:bold;letter-spacing:1px;text-transform:uppercase">${BRAND_NAME} &nbsp;·&nbsp; ${labels[kind]}</p>`,
        },
        content: {
            html: [
                ...paragraphs.map(copy => paragraphHtml(escapeHtml(copy))),
                ...(action && link ? [buttonHtml(action.label, link.href)] : []),
            ].join('\n'),
            text: [...paragraphs, ...(action && link ? [`${action.label}: ${link.href}`] : [])].join('\n\n'),
        },
    });
}

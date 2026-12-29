import { BRAND_NAME, FORMER_NAME, SUPPORT_EMAIL } from '../../brand';
import { escapeHtml } from '../escape-html';

const labels = {
    site_announcement: 'Site announcement',
    home_admin: 'Home Admin notice',
    home_invitation: 'Home invitation',
    maintenance: 'Scheduled maintenance',
    service_restored: 'Service restored',
    legacy_reconnect: 'Reconnect notice',
};

/** Resend replaces this with a personal link, but only in a broadcast. */
export const RESEND_UNSUBSCRIBE_URL = '{{{RESEND_UNSUBSCRIBE_URL}}}';

export interface Notice {
    kind: keyof typeof labels;
    subject: string;
    preview: string;
    heading: string;
    paragraphs: readonly [string, ...string[]];
    /** Numbered instructions shown just before the button. */
    steps?: { heading: string; items: readonly [string, ...string[]] };
    action?: { label: string; path: string };
    /** Paragraphs shown after the button. */
    closing?: readonly string[];
    footer: string;
    /** An HTTPS URL, or `RESEND_UNSUBSCRIBE_URL` for a broadcast. */
    unsubscribeUrl?: string;
}

function https(value: string): URL {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password) throw new Error('Expected an HTTPS URL');
    return url;
}

/** Pass the configured app origin. All copy is plain text, including Home names. */
export function buildNoticeEmail(appUrl: string, notice: Notice) {
    const { kind, subject, preview, heading, paragraphs, steps, action, closing = [], footer, unsubscribeUrl } = notice;
    if (/[\r\n]/.test(subject)) throw new Error('Invalid email subject');
    const origin = https(appUrl).origin;
    const link = action && new URL(action.path, origin);
    if (link && (link.origin !== origin || link.username || link.password)) {
        throw new Error('Expected an action on the app origin');
    }
    const unsubscribe = unsubscribeUrl === RESEND_UNSUBSCRIBE_URL
        ? unsubscribeUrl : unsubscribeUrl && https(unsubscribeUrl).href;
    const renamed = kind === 'legacy_reconnect';
    // Recipients may only know the old name, so it leads instead of the usual label.
    const label = renamed ? `${FORMER_NAME} is now ${BRAND_NAME}` : `${BRAND_NAME} · ${labels[kind]}`;
    const labelStyle = renamed ? 'font-size:17px;line-height:24px'
        : 'font-size:13px;line-height:20px;letter-spacing:1px;text-transform:uppercase';
    const banner = renamed ? 'pwusage-to-grid-squirrel.jpg'
        : `frankie-${kind === 'site_announcement' ? 'announcement' : 'mail'}.jpg`;
    const paragraph = (copy: string) => `<p style="margin:12px 0 0">${escapeHtml(copy)}</p>`;
    const text = [
        label, heading, ...paragraphs,
        steps && [steps.heading, ...steps.items.map((step, i) => `${i + 1}. ${step}`)].join('\n'),
        action && link && `${action.label}: ${link.href}`,
        ...closing, footer, `Questions? ${SUPPORT_EMAIL}`, unsubscribe && `Unsubscribe: ${unsubscribe}`,
    ].filter(Boolean).join('\n\n');

    const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(subject)}</title>
</head>
<body style="margin:0;background:#f4f3fb">
<div style="display:none;max-height:0;overflow:hidden;mso-hide:all">${escapeHtml(preview)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="#f4f3fb">
<tr><td align="center" style="padding:24px 12px">
<!--[if mso]><table role="presentation" width="600"><tr><td><![endif]-->
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="#ffffff" style="max-width:600px;border-radius:18px;overflow:hidden;font-family:Arial,sans-serif;color:#030b2a">
<tr><td><img src="${origin}/brand/${banner}" alt="" width="600" style="display:block;width:100%;max-width:600px;height:auto;border:0"></td></tr>
<tr><td align="left" style="padding:30px 6%;font-size:16px;line-height:25px;overflow-wrap:anywhere">
<p style="margin:0 0 12px;color:#7020b9;font-weight:bold;${labelStyle}">${escapeHtml(label)}</p>
<h1 style="margin:0 0 16px;font-size:28px;line-height:34px;color:#030b2a">${escapeHtml(heading)}</h1>
${paragraphs.map(paragraph).join('\n')}
${steps ? `<p style="margin:22px 0 0;font-weight:bold">${escapeHtml(steps.heading)}</p>
<ol style="margin:6px 0 0;padding-left:24px">${steps.items.map(step => `<li style="margin-top:6px">${escapeHtml(step)}</li>`).join('')}</ol>` : ''}
${action && link ? `<table role="presentation" cellpadding="0" cellspacing="0" style="margin-top:24px">
<tr><td bgcolor="#311364" style="border-radius:10px;mso-padding-alt:14px 22px">
<a href="${escapeHtml(link.href)}" style="display:inline-block;padding:14px 22px;color:#ffffff;font-weight:bold;line-height:20px;text-decoration:none">${escapeHtml(action.label)}</a>
</td></tr></table>` : ''}
${closing.length ? `<div style="margin-top:24px">${closing.map(paragraph).join('\n')}</div>` : ''}
</td></tr>
<tr><td align="left" bgcolor="#faf9ff" style="border-top:1px solid #e7d8ff;padding:20px 6%;font-size:14px;line-height:21px;color:#494363">
${escapeHtml(footer)}
<p style="margin:8px 0 0">Questions? <a style="color:#311364" href="mailto:${SUPPORT_EMAIL}">${SUPPORT_EMAIL}</a>
${unsubscribe ? ` · <a style="color:#311364" href="${escapeHtml(unsubscribe)}">Unsubscribe</a>` : ''}</p>
</td></tr>
</table>
<!--[if mso]></td></tr></table><![endif]-->
</td></tr></table>
</body></html>`;
    return { subject, text, html, banner };
}

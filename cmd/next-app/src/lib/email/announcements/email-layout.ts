import { SUPPORT_EMAIL } from '../../brand';
import { escapeHtml } from '../../escape-html';

export interface EmailLayout {
    subject: string;
    preview: string;
    label: { text: string; html: string };
    heading: string;
    /** Trusted HTML and its matching plain text. */
    content: { html: string; text: string };
    /** A file in `public/brand`. */
    banner: string;
    footer: string;
    unsubscribeUrl?: string;
}

/** Resend replaces this with a personal link, but only in a broadcast. */
export const RESEND_UNSUBSCRIBE_URL = '{{{RESEND_UNSUBSCRIBE_URL}}}';

export function httpsUrl(value: string): URL {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password) throw new Error('Expected an HTTPS URL');
    return url;
}

export const paragraphHtml = (innerHtml: string) => `<p style="margin:12px 0 0">${innerHtml}</p>`;

export function buttonHtml(label: string, href: string): string {
    return `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:24px 0">
<tr><td bgcolor="#311364" style="border-radius:10px;mso-padding-alt:14px 22px">
<a href="${escapeHtml(href)}" style="display:inline-block;padding:14px 22px;color:#ffffff;font-weight:bold;line-height:20px;text-decoration:none">${escapeHtml(label)}</a>
</td></tr></table>`;
}

/** The banner, card and footer every announcement shares. */
export function renderEmail(appUrl: string, layout: EmailLayout) {
    const { subject, preview, label, heading, content, banner, footer, unsubscribeUrl } = layout;
    if (/[\r\n]/.test(subject)) throw new Error('Invalid email subject');
    const origin = httpsUrl(appUrl).origin;
    const unsubscribe = unsubscribeUrl === RESEND_UNSUBSCRIBE_URL
        ? unsubscribeUrl : unsubscribeUrl && httpsUrl(unsubscribeUrl).href;
    const text = [
        label.text, heading, content.text, footer,
        `Questions? ${SUPPORT_EMAIL}`, unsubscribe && `Unsubscribe: ${unsubscribe}`,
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
${label.html}
<h1 style="margin:0 0 16px;font-size:28px;line-height:34px;color:#030b2a">${escapeHtml(heading)}</h1>
${content.html}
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

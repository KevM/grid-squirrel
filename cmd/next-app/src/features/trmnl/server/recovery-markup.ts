import QRCode from 'qrcode';
import { continueUrl } from '@/lib/continue-logic';

export async function recoveryMarkup(
    baseUrl: string, title: string, label: string, targetPath: '/account' | '/trmnl/recover' | '/login', lastReading?: string,
) {
    const logoUrl = `${baseUrl}/apple-touch-icon.png`;
    // Route the device QR through the /continue gate. Scanning from the iOS
    // lock-screen / Control Center scanner opens links in a cookie-less,
    // ephemeral context, so a direct link to the (session-gated) manage/settings
    // page forces a futile re-auth every time. /continue forwards when a session
    // exists and otherwise tells the user to scan with the Camera app instead.
    const manageUrl = continueUrl(baseUrl, targetPath);

    // Generate QR Code with High error correction ('H') to support the centered logo overlay
    const qrDataUrl = await QRCode.toDataURL(manageUrl, {
        margin: 2,
        width: 300,
        errorCorrectionLevel: 'H'
    });

    const qr = `
        <div style="position: relative; width: 150px; height: 150px; flex-shrink: 0;">
            <img src="${qrDataUrl}" style="width: 150px; height: 150px; display: block;" />
            <div style="position: absolute; top: 50%; left: 50%; transform: translate(-50%, -50%); width: 28px; height: 28px; background-color: white; border-radius: 50%; display: flex; align-items: center; justify-content: center; box-shadow: 0 1px 3px rgba(0,0,0,0.1);">
                <img src="${logoUrl}" style="width: 22px; height: 22px; border-radius: 50%;" />
            </div>
        </div>
    `;
    function renderQr(view: 'full' | 'half_vertical' | 'half_horizontal' | 'quadrant') {
        const compact = view === 'half_horizontal' || view === 'quadrant';
        return `
            <div class="view view--${view}">
                <div class="layout ${compact ? 'layout--row' : 'layout--col'} layout--center">
                    ${compact ? qr : ''}
                    <div class="flex flex--col">
                        <span class="title title--small">${title}</span>
                        ${lastReading ? `<span class="label label--small">Last reading</span><span class="label label--small">${lastReading}</span>` : ''}
                        ${compact ? '' : qr}
                        <span class="label">${label}</span>
                    </div>
                </div>
            </div>
        `;
    }

    return {
        markup: renderQr('full'),
        markup_half_vertical: renderQr('half_vertical'),
        markup_half_horizontal: renderQr('half_horizontal'),
        markup_quadrant: renderQr('quadrant'),
    };
}

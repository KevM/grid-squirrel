import { teslaAppClientId, type TeslaAppId } from './tesla-apps';
import { getAppBaseUrl } from './url-utils';

export function teslaRevokeConsentUrl(app: TeslaAppId, backPath: string): string | null {
    const clientId = teslaAppClientId(app);
    if (!clientId) return null;
    const params = new URLSearchParams({
        revoke_client_id: clientId,
        back_url: getAppBaseUrl() + backPath,
    });
    return `https://auth.tesla.com/user/revoke/consent?${params}`;
}

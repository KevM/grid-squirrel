import { accountsSignInEnabled } from './accounts-flag';

export interface WebAuthnRelyingParty {
    rpId: string;
    origin: string;
    rpName: 'Grid Squirrel';
}

/** The relying party from `WEBAUTHN_RP_ID`, or null when it is unset. */
export function webauthnRelyingParty(): WebAuthnRelyingParty | null {
    const rpId = process.env.WEBAUTHN_RP_ID?.trim().toLowerCase();
    if (!rpId) return null;
    return { rpId, origin: `https://${rpId}`, rpName: 'Grid Squirrel' };
}

/**
 * Passkeys exist only when the switch is on, a relying party is configured and the request
 * arrives on exactly that host: a credential is bound to its RP ID, so any other host (a preview
 * deployment, the beta site) cannot register or use one.
 */
export function passkeysAvailableForHost(hostHeader: string | null): boolean {
    if (!accountsSignInEnabled()) return false;
    const rp = webauthnRelyingParty();
    if (!rp) return false;
    return hostHeader?.replace(/:\d+$/, '').toLowerCase() === rp.rpId;
}

/** The same rule for a route: the request's `Host`. Pages use `passkeysAvailableForHost(headers().get('host'))`. */
export function passkeysAvailable(request: Request): boolean {
    return passkeysAvailableForHost(request.headers.get('host'));
}

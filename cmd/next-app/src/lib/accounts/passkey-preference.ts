/** Host-only UI hint. A successful ceremony arms one future prompt. */
export const PASSKEY_PREFERRED = 'passkey_preferred';

export function rememberPasskey(): void {
    try {
        const secure = location.protocol === 'https:' ? '; Secure' : '';
        document.cookie = `${PASSKEY_PREFERRED}=true; Max-Age=31536000; Path=/; SameSite=Lax${secure}`;
    } catch {
        // Storage restrictions must never turn a verified sign-in into a failure.
    }
}

export function consumePasskeyPreference(): boolean {
    try {
        const preferred = () => document.cookie.split('; ').includes(`${PASSKEY_PREFERRED}=true`);
        if (!preferred()) return false;
        document.cookie = `${PASSKEY_PREFERRED}=; Max-Age=0; Path=/; SameSite=Lax`;
        return !preferred();
    } catch {
        return false;
    }
}

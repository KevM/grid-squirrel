import type { NextRequest, NextResponse } from 'next/server';
import { isSecureRequest } from '@/lib/request-security';

/** Host-only UI hint. A successful ceremony arms one future prompt. */
const PASSKEY_PREFERRED = 'passkey_preferred';
export const SIGNED_OUT = 'passkey_signed_out';

export function prefersPasskey(cookies: { get(name: string): { value: string } | undefined }): boolean {
    return cookies.get(PASSKEY_PREFERRED)?.value === 'true' && cookies.get(SIGNED_OUT)?.value !== 'true';
}

// Keep the immediate landing quiet even if a registration in another tab
// finishes after logout. The landing consumes this marker, with an expiry
// in case the redirect never arrives.
export function pausePasskeyPrompt(response: NextResponse, request: NextRequest): void {
    response.cookies.set(SIGNED_OUT, 'true', {
        secure: isSecureRequest(request), maxAge: 60, path: '/', sameSite: 'lax',
    });
}

export function forgetPasskey(response: NextResponse, request: NextRequest): void {
    response.cookies.delete(PASSKEY_PREFERRED);
    pausePasskeyPrompt(response, request);
}

// Issue this on the server so browser limits on script-created cookies don't
// expire the preference before a returning user's session ends.
export function rememberPasskey(response: NextResponse, request: NextRequest): void {
    response.cookies.set(PASSKEY_PREFERRED, 'true', {
        secure: isSecureRequest(request), maxAge: 365 * 24 * 60 * 60, path: '/', sameSite: 'lax',
    });
}

export function consumePasskeyPreference(): boolean {
    try {
        const preferred = () => document.cookie.split('; ').includes(`${PASSKEY_PREFERRED}=true`);
        if (!preferred() || document.cookie.split('; ').includes(`${SIGNED_OUT}=true`)) return false;
        document.cookie = `${PASSKEY_PREFERRED}=; Max-Age=0; Path=/; SameSite=Lax`;
        return !preferred();
    } catch {
        return false;
    }
}

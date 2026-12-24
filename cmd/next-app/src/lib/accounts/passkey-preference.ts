import type { NextRequest, NextResponse } from 'next/server';
import { isSecureRequest } from '@/lib/request-security';

// Limit the number of challenge cookies a browser can accumulate across tabs.
export const AUTOFILL_SLOTS = ['0', '1', '2', '3'] as const;
export type SignInMode = 'manual' | 'automatic' | typeof AUTOFILL_SLOTS[number];

/** Host-only UI hint. A successful ceremony arms one future prompt. */
const PASSKEY_PREFERRED = 'passkey_preferred';
export const PASSKEY_KNOWN = 'passkey_known';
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
    response.cookies.delete(PASSKEY_KNOWN);
    pausePasskeyPrompt(response, request);
}

// Issue this on the server so browser limits on script-created cookies don't
// expire the preference before a returning user's session ends.
export function rememberPasskey(response: NextResponse, request: NextRequest): void {
    const options = {
        secure: isSecureRequest(request), maxAge: 365 * 24 * 60 * 60, path: '/', sameSite: 'lax',
    } as const;
    response.cookies.set(PASSKEY_PREFERRED, 'true', options);
    // Only the server needs the lasting hint for button order. Dismissing a sheet
    // consumes the automatic prompt without forgetting a successful passkey.
    response.cookies.set(PASSKEY_KNOWN, 'true', { ...options, httpOnly: true });
}

export function hasPasskeyPreference(): boolean {
    try {
        const entries = document.cookie.split('; ');
        return entries.includes(`${PASSKEY_PREFERRED}=true`) && !entries.includes(`${SIGNED_OUT}=true`);
    } catch {
        return false;
    }
}

export function consumePasskeyPreference(): boolean {
    try {
        if (!hasPasskeyPreference()) return false;
        document.cookie = `${PASSKEY_PREFERRED}=; Max-Age=0; Path=/; SameSite=Lax`;
        return !hasPasskeyPreference();
    } catch {
        return false;
    }
}

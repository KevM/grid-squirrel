import { startAuthentication, startRegistration } from '@simplewebauthn/browser';
import type { PublicKeyCredentialCreationOptionsJSON, PublicKeyCredentialRequestOptionsJSON } from '@simplewebauthn/browser';
import type { SignInMode } from '@/lib/accounts/passkey-preference';
import { UNAVAILABLE_MESSAGE, verifyErrorMessage } from './copy';

export const PASSKEY_FAILED_MESSAGE = "That passkey didn't work. Try again or sign in with email.";
export const NO_CONFIRMED_EMAIL_MESSAGE = 'Confirm your email first, then add a passkey.';

/** `message: null` means the person cancelled (or autofill had nothing to say): show nothing. */
export type PasskeyResult<T = undefined> = ({ ok: true } & (T extends undefined ? object : T)) | { ok: false; message: string | null };

/** The person closing the OS sheet, or this page ending the ceremony. */
function isCancelled(error: unknown): boolean {
    return error instanceof Error && (error.name === 'NotAllowedError' || error.name === 'AbortError');
}

async function post(url: string, body?: unknown, mode: SignInMode = 'manual'): Promise<Response> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (mode === 'automatic') headers['x-passkey-auto'] = '1';
    else if (mode !== 'manual') headers['x-passkey-autofill'] = mode;
    return fetch(url, {
        method: 'POST',
        ...(url === '/api/auth/passkey/options' ? { signal: AbortSignal.timeout?.(15000) } : {}),
        headers,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
}

async function readJson<T>(response: Response): Promise<T> {
    return (await response.json().catch(() => ({}))) as T;
}

export async function requestSignInOptions(mode: SignInMode = 'manual'): Promise<PasskeyResult<{
    optionsJSON: PublicKeyCredentialRequestOptionsJSON;
    mode: SignInMode;
}>> {
    try {
        const response = await post('/api/auth/passkey/options', undefined, mode);
        if (response.status === 204) return { ok: false, message: null };
        if (!response.ok) {
            const body = await readJson<{ retryAfter?: string }>(response);
            return { ok: false, message: response.status === 429 ? verifyErrorMessage('retry_later', body.retryAfter) : UNAVAILABLE_MESSAGE };
        }
        return { ok: true, mode, optionsJSON: await readJson<PublicKeyCredentialRequestOptionsJSON>(response) };
    } catch {
        return { ok: false, message: UNAVAILABLE_MESSAGE };
    }
}

/** Autofill and the button can share a pending request. Only the active ceremony may use it. */
export async function signInWithPasskey(
    autofill: boolean,
    pending: ReturnType<typeof requestSignInOptions>,
    shouldContinue: () => boolean = () => true,
    onVerifying?: () => void,
): Promise<PasskeyResult<{ next: string | undefined }>> {
    const options = await pending;
    if (!shouldContinue()) return { ok: false, message: null };
    if (!options.ok) return autofill ? { ok: false, message: null } : options;
    const { optionsJSON } = options;

    let credential: Awaited<ReturnType<typeof startAuthentication>>;
    try {
        credential = await startAuthentication({ optionsJSON, useBrowserAutofill: autofill });
    } catch (error) {
        return { ok: false, message: isCancelled(error) ? null : PASSKEY_FAILED_MESSAGE };
    }

    if (!shouldContinue()) return { ok: false, message: null };
    onVerifying?.();
    try {
        const response = await post('/api/auth/passkey/verify', credential, options.mode);
        const body = await readJson<{ next?: string; error?: string; retryAfter?: string }>(response);
        if (response.ok) return { ok: true, next: body.next };
        return { ok: false, message: response.status === 429 ? verifyErrorMessage('retry_later', body.retryAfter) : PASSKEY_FAILED_MESSAGE };
    } catch {
        return { ok: false, message: UNAVAILABLE_MESSAGE };
    }
}

async function registrationError(response: Response, fallback: string): Promise<PasskeyResult> {
    const body = await readJson<{ error?: string; retryAfter?: string }>(response);
    if (response.status === 429) return { ok: false, message: verifyErrorMessage('retry_later', body.retryAfter) };
    if (body.error === 'no_confirmed_email') return { ok: false, message: NO_CONFIRMED_EMAIL_MESSAGE };
    if (body.error === 'passkey_limit') return { ok: false, message: 'You have 20 passkeys. Remove one to add another.' };
    return { ok: false, message: fallback };
}

/** Registers a passkey for the signed-in account. */
export async function registerPasskey(): Promise<PasskeyResult> {
    let optionsJSON: PublicKeyCredentialCreationOptionsJSON;
    try {
        const response = await post('/api/account/passkeys/registration-options');
        if (!response.ok) return registrationError(response, UNAVAILABLE_MESSAGE);
        optionsJSON = await readJson<PublicKeyCredentialCreationOptionsJSON>(response);
    } catch {
        return { ok: false, message: UNAVAILABLE_MESSAGE };
    }

    let credential: Awaited<ReturnType<typeof startRegistration>>;
    try {
        credential = await startRegistration({ optionsJSON });
    } catch (error) {
        return { ok: false, message: isCancelled(error) ? null : PASSKEY_FAILED_MESSAGE };
    }

    try {
        const response = await post('/api/account/passkeys/registration', credential);
        return response.ok ? { ok: true } : registrationError(response, PASSKEY_FAILED_MESSAGE);
    } catch {
        return { ok: false, message: UNAVAILABLE_MESSAGE };
    }
}

/** Remembers on this device that the offer was answered. Best effort: the offer is only a courtesy. */
export async function markPasskeyOfferSeen(): Promise<void> {
    try {
        await post('/api/account/passkey-offer-seen');
    } catch {
        // Seeing the offer once more is harmless.
    }
}

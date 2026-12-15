import { sameSitePath } from '@/lib/safe-path';

/** Sign-in copy for the emailed code and link screens. Plain words, per docs/voice-and-terms.md. */

export const UNAVAILABLE_MESSAGE = "Sign-in isn't available right now. Try again in a minute.";

export function formatRetryTime(retryAfter: string): string {
    const date = new Date(retryAfter);
    if (Number.isNaN(date.getTime())) return 'a few minutes';
    return date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

export function quotaMessage(retryAfter: string): string {
    return `We couldn't send your email right now. Try again after ${formatRetryTime(retryAfter)}.`;
}

export function tooManyCodesMessage(retryAfter: string): string {
    return `Too many codes. Try again after ${formatRetryTime(retryAfter)}.`;
}

export function verifyErrorMessage(error: string | undefined, retryAfter?: string): string {
    switch (error) {
        case 'bad_secret': return "That code isn't right. Check it and try again.";
        case 'expired':
        case 'used': return 'This code has expired. Send a new one.';
        case 'too_many_attempts': return 'Too many tries. Send a new code.';
        case 'unauthorized': return 'Sign in on this device first, then open the link again.';
        case 'email_in_use': return 'That email is already used by another Grid Squirrel account.';
        case 'tesla_email_of_other_account': return 'That email belongs to another Grid Squirrel account. Use a different email, or sign in with this one to use that account.';
        case 'retry_later': return `Too many tries. Try again after ${formatRetryTime(retryAfter ?? '')}.`;
        default: return UNAVAILABLE_MESSAGE;
    }
}

/** The server's `next` or a callback is used only when it is a path on this site. Otherwise `fallback`. */
export function safeNextPath(next: unknown, fallback = '/account'): string {
    return (typeof next === 'string' ? sameSitePath(next) : null) ?? fallback;
}

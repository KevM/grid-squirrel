/** What the connect decision needs to know about one account. Pure data; no DB or framework types. */
export interface ConnectAccountSummary {
    id: string;
    isActive: boolean;
    confirmedEmail: string | null; // email when email_verified_at is set
    isEmpty: boolean; // see getConnectAccountSummary in account-fold.ts
}

export type ConnectRefusal = 'owned_by_confirmed_account' | 'signed_in_account_not_empty' | 'resolved_account_inactive';

export type ConnectDecision =
    | { kind: 'same' }
    | { kind: 'fold'; from: string; into: string }
    | { kind: 'refuse'; reason: ConnectRefusal; maskedEmail?: string };

/**
 * Decides what happens when a signed-in account connects a Tesla login that resolves to `resolved`.
 * Rule order: signed-in inactive (throws) → same → resolved inactive → signed-in not empty →
 * resolved has a confirmed email → fold.
 */
export function decideProviderConnect(signedIn: ConnectAccountSummary, resolved: ConnectAccountSummary): ConnectDecision {
    if (!signedIn.isActive) {
        throw new Error('signed-in account inactive');
    }
    if (signedIn.id === resolved.id) {
        return { kind: 'same' };
    }
    if (!resolved.isActive) {
        return { kind: 'refuse', reason: 'resolved_account_inactive' };
    }
    if (!signedIn.isEmpty) {
        return { kind: 'refuse', reason: 'signed_in_account_not_empty' };
    }
    if (resolved.confirmedEmail !== null) {
        return {
            kind: 'refuse',
            reason: 'owned_by_confirmed_account',
            maskedEmail: maskEmail(resolved.confirmedEmail),
        };
    }
    return { kind: 'fold', from: signedIn.id, into: resolved.id };
}

/** `jane@example.com` → `j•••@example.com`. Keeps the first character of the local part and the domain as written. */
export function maskEmail(address: string): string {
    const at = address.lastIndexOf('@');
    if (at < 1) {
        throw new Error('maskEmail needs a local part and a domain');
    }
    const firstLocal = [...address.slice(0, at)][0];
    return `${firstLocal}•••${address.slice(at)}`;
}

/** Used when a race-lost fold has no masked address to show. */
const OWNED_WITHOUT_ADDRESS_COPY =
    "This Tesla account is already connected to another Grid Squirrel account. Sign in with that account's email, or have the owner invite you in the Tesla app.";

const REFUSAL_COPY: Record<ConnectRefusal, string> = {
    owned_by_confirmed_account:
        'This Tesla account is already connected to {masked}. Sign in with that email, or have the owner invite you in the Tesla app.',
    signed_in_account_not_empty: 'Your account is already connected to a different Tesla account.',
    resolved_account_inactive: "This Tesla account's Grid Squirrel account is closed. Contact support to reopen it.",
};

/** The user-facing refusal copy from docs/voice-and-terms.md. */
export function connectRefusalMessage(decision: Extract<ConnectDecision, { kind: 'refuse' }>): string {
    const copy = REFUSAL_COPY[decision.reason];
    if (decision.reason !== 'owned_by_confirmed_account') {
        return copy;
    }
    const masked = decision.maskedEmail;
    if (masked === undefined) {
        return OWNED_WITHOUT_ADDRESS_COPY;
    }
    return copy.replace('{masked}', () => masked);
}

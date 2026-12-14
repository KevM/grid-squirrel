/**
 * Sender identity and the non-production recipient allowlist for outbound email.
 *
 * Production is `VERCEL_ENV === 'production'`. Every other environment (beta
 * preview, local, CI) may only email addresses listed in `EMAIL_ALLOWLIST`.
 *
 * Env is read on every call, never memoized, matching `requireEnv` in `src/lib/env.ts`.
 */

import { SUPPORT_EMAIL } from '@/lib/brand';

export const EMAIL_FROM = 'Grid Squirrel <hello@mail.gridsquirrel.app>';
export const EMAIL_REPLY_TO = SUPPORT_EMAIL;

export function normalizeEmailAddress(address: string): string {
    return address.trim().toLowerCase();
}

export function isProductionEmail(): boolean {
    return process.env.VERCEL_ENV === 'production';
}

function allowlist(): Set<string> {
    const raw = process.env.EMAIL_ALLOWLIST ?? '';
    return new Set(
        raw
            .split(',')
            .map(normalizeEmailAddress)
            .filter((entry) => entry.length > 0),
    );
}

export function mayEmail(address: string): boolean {
    if (isProductionEmail()) {
        return true;
    }
    return allowlist().has(normalizeEmailAddress(address));
}

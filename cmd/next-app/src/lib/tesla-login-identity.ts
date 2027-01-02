import type { checkCallbackToken } from './tesla-id-token';
import { TeslaRegionError } from './tesla-fleet-errors';
import type { TeslaClient } from './tesla-client';
import type { TeslaUserInfo } from './tesla-fleet-contract';
import type * as accountOps from './user-repo';
import { accountFingerprint, logEvent } from './observability';

type CheckedToken = Extract<Awaited<ReturnType<typeof checkCallbackToken>>, { status: 'checked' }>;
type IdentityConflict = { status: 'identity-conflict' };

/**
 * Whether a login may take over `existing`, the account that already owns the
 * login's email, when no account is bound to the login's subject yet.
 *
 * `trustedSubject` is the login's Tesla `sub` only when it is trustworthy: the
 * ID-token signature verified, or (on the unknown-signing-key path) Fleet user
 * info confirmed it. An unconfirmed `sub` is never passed here.
 *
 * - Without a trusted subject nothing is adopted: an email alone cannot prove
 *   which Tesla account an existing row belongs to, so such a login may only
 *   create a new account.
 * - An account bound to a subject (`tesla_subject`) is never adopted by email:
 *   its own subject would have found it by `getByTeslaSubject` first.
 * - An unbound legacy row keyed by email address (a Tesla subject never
 *   contains '@') is adopted: the intended migration. The upsert then binds
 *   the trusted subject to it atomically.
 * - An unbound subject-keyed row (written before `tesla_subject` existed) is
 *   adopted only by that same trusted subject.
 */
function mayAdoptAccountByEmail(
    existing: { id: string; tesla_subject?: string | null }, trustedSubject: string | undefined,
): boolean {
    if (trustedSubject === undefined) return false;
    if (existing.tesla_subject) return existing.tesla_subject === trustedSubject;
    return existing.id.includes('@') || existing.id === trustedSubject;
}

// Only the profile and account lookups are available here. No credential or membership writes.
export async function resolveLoginIdentity(
    client: Pick<TeslaClient, 'getUserInfo'>,
    userRepo: Pick<typeof accountOps, 'getByTeslaSubject' | 'getByTeslaEmail'>,
    { decoded, signatureVerified }: CheckedToken,
) {
    let userInfo: TeslaUserInfo | null = null;
    let userInfoError: unknown;
    try {
        userInfo = await client.getUserInfo();
    } catch (error) {
        userInfoError = error;
        console.error('[TeslaAuthService] Failed to fetch user info:', error);
    }

    const tokenSubject = typeof decoded.sub === 'string' && decoded.sub !== '' ? decoded.sub : undefined;
    let trustedSubject: string | undefined;
    let userEmail = userInfo?.email;
    if (signatureVerified) {
        trustedSubject = tokenSubject;
        if (!userEmail && decoded.email) userEmail = decoded.email as string;
    } else {
        // Without a verified signature, Fleet must independently establish the identity.
        if (!userInfo || !userEmail) {
            if (userInfoError instanceof TeslaRegionError) {
                return { status: 'fleet-api-failed', reason: 'region' } as const;
            }
            console.error('[TeslaAuthService] Fallback auth failed: getUserInfo() call failed or returned no user email');
            return { status: 'invalid-id-token' } as const;
        }

        if (decoded.email && decoded.email.toLowerCase() !== userEmail.toLowerCase()) {
            console.error('[TeslaAuthService] Fallback auth failed: decoded.email mismatch with userInfo.email');
            return { status: 'invalid-id-token' } as const;
        }

        const userInfoExplicitSub = userInfo.sub ?? userInfo.id;
        if (decoded.sub && userInfoExplicitSub && decoded.sub !== userInfoExplicitSub) {
            console.error('[TeslaAuthService] Fallback auth failed: decoded.sub mismatch with userInfo.sub/id', {
                decodedSub: decoded.sub,
                userInfoExplicitSub
            });
            return { status: 'invalid-id-token' } as const;
        }

        // Log-only check for vault_uuid to avoid false-positive lockouts if vault_uuid is in a different namespace
        if (decoded.sub && userInfo.vault_uuid && decoded.sub !== userInfo.vault_uuid) {
            console.warn('[TeslaAuthService] Note: decoded.sub does not match userInfo.vault_uuid (different ID namespaces)', {
                decodedSub: decoded.sub,
                vaultUuid: userInfo.vault_uuid
            });
        }

        if (tokenSubject && (tokenSubject === userInfoExplicitSub || tokenSubject === userInfo.vault_uuid)) {
            trustedSubject = tokenSubject;
        }
    }

    const candidateId = trustedSubject ?? userEmail;
    if (!candidateId) {
        console.error('[TeslaAuthService] Could not establish user identity');
        return { status: 'invalid-id-token' } as const;
    }

    // Fail closed before any write: no credentials, memberships or session.
    const identityConflict = (
        loginId: string, existingId: string, stage: 'lookup' | 'unique-retry' | 'bind',
    ): IdentityConflict => {
        logEvent('warn', 'tesla.sign-in.identity-conflict', {
            accountId: accountFingerprint(loginId), existingAccountId: accountFingerprint(existingId),
            stage, signatureVerified, subjectTrusted: trustedSubject !== undefined,
        });
        return { status: 'identity-conflict' };
    };
    /**
     * The account this login belongs to: the one bound to its trusted
     * subject, else the adoptable account that owns its email, else
     * `candidateId` for a new account.
     */
    const reconcileAccount = async (
        stage: 'lookup' | 'unique-retry',
    ): Promise<{ userId: string } | { conflict: IdentityConflict }> => {
        if (trustedSubject) {
            const bound = await userRepo.getByTeslaSubject(trustedSubject);
            if (bound) return { userId: bound.id };
        }
        const existing = userEmail ? await userRepo.getByTeslaEmail(userEmail) : null;
        if (!existing) return { userId: candidateId };
        if (!mayAdoptAccountByEmail(existing, trustedSubject)) {
            return { conflict: identityConflict(candidateId, existing.id, stage) };
        }
        if (existing.id !== candidateId) {
            console.log('[TeslaAuthService] Reconciled login to existing user account by email:', {
                existingAccountId: accountFingerprint(existing.id), stage,
            });
        }
        return { userId: existing.id };
    };

    const account = await reconcileAccount('lookup');
    if ('conflict' in account) return account.conflict;
    return {
        status: 'resolved' as const,
        userId: account.userId,
        userEmail,
        trustedSubject,
        identityConflict,
        // A concurrent login may have bound the account. Retry using exactly the same evidence.
        retryLookup: () => reconcileAccount('unique-retry'),
    };
}

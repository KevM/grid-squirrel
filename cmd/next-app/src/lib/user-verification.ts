import { randomUUID } from 'node:crypto';
import type { User, Site } from './db';
import { accountFingerprint, flushLogEvents, logEvent } from './observability';
import type { TeslaClient } from './tesla-client';
import { isTeslaAuthError } from './tesla-fleet-errors';
import { isRefreshLeaseActive, requiresTeslaReconnect } from './tesla-refresh-outcome';
import * as accountOps from './user-repo';
import { isNeverTeslaAccount } from './user-repo';
import { verificationStore } from './user-verification-store';

export class UserVerification {
    constructor(private readonly users: Pick<typeof accountOps, 'getAllUsers'> = accountOps) {}

    async verifyUserStatus(
        user: Pick<User, 'id' | 'auth_status' | 'is_active' | 'last_checked_at'> & { sites?: Pick<Site, 'id'>[] },
        deps?: { createClient?: (siteId: string) => Promise<Pick<TeslaClient, 'getLiveStatus'> | null> }
    ): Promise<{ status: string; error?: string }> {
        const started = Date.now();
        const verificationId = randomUUID();
        let siteId: string | undefined;
        let phase: 'auth-snapshot' | 'site-lookup' | 'client-construction' | 'live-status' | 'status-write' = 'auth-snapshot';
        // These are the batch-selection snapshot, not a fresh read of auth state.
        const snapshot = {
            accountId: accountFingerprint(user.id),
            siteIds: user.sites?.map(site => site.id),
            selectedAuthStatus: user.auth_status ?? null,
            selectedIsActive: user.is_active ?? null,
            selectedLastCheckedAt: user.last_checked_at
                ? new Date(user.last_checked_at).toISOString() : null,
        };
        logEvent('info', 'tesla.user-verification.started', { verificationId, ...snapshot });
        const finish = (outcome: string, reason: string, error?: unknown, errorMessage?: string) => {
            logEvent(outcome === 'revoked' || outcome === 'error' ? 'warn' : 'info',
                'tesla.user-verification.completed', {
                    verificationId, siteId, ...snapshot, outcome, reason,
                    durationMs: Date.now() - started, ...(error ? { error } : {}),
                });
            flushLogEvents();
            return { status: outcome, ...(errorMessage ? { error: errorMessage } : {}) };
        };
        try {
            // xmin identifies this row version, not just its current status.
            // A login, refresh, revocation, or session-version bump during the
            // network check must supersede every eventual verification write.
            // No transaction/row lock is held across a Tesla request.
            const store = verificationStore(user.id);
            const initial = await store.snapshot();
            if (!initial) return finish('missing', 'account-missing');
            if (!initial.auth_version) throw new Error('Account verification snapshot did not include a row version');

            if (initial.is_active === false) return finish('inactive', 'account-ineligible');
            if (requiresTeslaReconnect(initial) || isRefreshLeaseActive(initial)) {
                return finish('reconnect_required', 'exchange-state-blocked');
            }

            const commitStatus = async (outcome: string, reason: string, error?: unknown, errorMessage?: string) => {
                phase = 'status-write';
                const result = await store.commit(initial, siteId, outcome);
                if (result.saved) return finish(outcome, reason, error, errorMessage);
                const { latest } = result;
                logEvent('info', 'tesla.user-verification.superseded', {
                    verificationId, siteId, accountId: snapshot.accountId, attemptedOutcome: outcome,
                    currentAuthStatus: latest?.auth_status ?? null,
                    currentIsActive: latest?.is_active ?? null,
                });
                // Report the retained state, without returning an obsolete
                // error alongside a successful newer login. The skipped write
                // deliberately leaves last_checked_at unchanged for a retry.
                const retainedStatus = !latest ? 'missing'
                    : latest.auth_status === 'active' && latest.is_active !== true ? 'inactive'
                    : latest.auth_status ?? (latest.is_active === true ? 'active' : 'inactive');
                return finish(retainedStatus, 'auth-state-changed');
            };

            // Get user's sites to test with
            phase = 'site-lookup';
            siteId = await store.firstSiteId();
            if (siteId === undefined) {
                // No sites - can't verify credentials
                return await commitStatus('no_sites', 'no-linked-site');
            }
            logEvent('info', 'tesla.user-verification.checking', { verificationId, siteId, ...snapshot });
            flushLogEvents();

            // Build the client through the site factory: it re-reads tokens fresh
            // from the DB at call time and wires the cross-instance locked refresh
            // handler. Verifying with tokens bulk-read minutes earlier and a raw
            // unlocked refresh can burn a rotated refresh token (invalid_grant)
            // and falsely revoke a healthy user.
            let createClient = deps?.createClient;
            if (!createClient) {
                const { createTeslaClientForSiteMember } = await import('./tesla-client-factory');
                // In rollback the connection may still point at a different member.
                createClient = id => createTeslaClientForSiteMember(id, user.id);
            }
            phase = 'client-construction';
            const client = await createClient(siteId);
            if (!client) {
                return await commitStatus('no_token', 'no-credentials');
            }

            try {
                phase = 'live-status';
                await client.getLiveStatus(siteId);
            } catch (err: unknown) {
                console.error(`[UserVerification] Error checking user ${user.id}:`, err);
                const errorMsg = err instanceof Error ? err.message : String(err);

                if (isTeslaAuthError(err)) {
                    return await commitStatus('error', 'fleet-access-rejected', err, errorMsg);
                }

                // Transient failure (Tesla 5xx, network, exhausted 429 retries):
                // record it but do NOT deactivate — is_active=false blocks every
                // authenticated route and JWT refresh, locking the user out over
                // a blip. auth_status='error' keeps the user in the cron's
                // "troubled" bucket so it re-verifies next run.
                return await commitStatus('error', 'transient-failure', err, errorMsg);
            }
            return await commitStatus('active', 'live-status-succeeded');
        } catch (error) {
            // Includes site lookup, client construction, and failed status writes.
            // A start without a completion also exposes platform termination.
            logEvent('error', 'tesla.user-verification.failed', {
                verificationId, siteId, ...snapshot, phase, reason: 'verification-interrupted',
                durationMs: Date.now() - started, error,
            });
            flushLogEvents();
            throw error;
        }
    }

    async verifyAllUserStatuses(deadlineMs = Infinity) {
        const users = await this.users.getAllUsers();
        logEvent('info', 'tesla.user-verification.batch-started', { userCount: users.length });
        let activeCount = 0;
        let inactiveCount = 0;
        let errorCount = 0;
        let skipCount = 0;
        let awaitingReconnect = 0;

        const staleThreshold = new Date(Date.now() - 24 * 60 * 60 * 1000);

        for (const user of users) {
            if (Date.now() >= deadlineMs - 5_000) break;
            // An email-only account never signed in to Tesla: nothing to verify, and it must not
            // be marked no_sites. Token-cleared Tesla accounts keep the handling below.
            if (isNeverTeslaAccount(user)) {
                skipCount++;
                continue;
            }
            // Only a new Tesla login changes these accounts, and verifyUserStatus would return
            // without a Tesla call or a write. Checking them anyway cost two events, an Axiom flush
            // and the pause below each: 71 such accounts made most of the run's time and events.
            if (user.is_active === false || requiresTeslaReconnect(user)) {
                if (user.is_active !== false) awaitingReconnect++;
                inactiveCount++;
                continue;
            }
            // Optimization: Skip if checked recently AND active
            const lastChecked = user.last_checked_at ? new Date(user.last_checked_at) : null;
            const isStale = !lastChecked || lastChecked < staleThreshold;
            const isTroubled = user.auth_status !== 'active' || !user.is_active;

            if (!isStale && !isTroubled) {
                skipCount++;
                logEvent('info', 'tesla.user-verification.skipped', {
                    siteIds: user.sites.map(site => site.id),
                    reason: 'recently-checked-active', selectedAuthStatus: user.auth_status,
                    selectedIsActive: user.is_active, selectedLastCheckedAt: lastChecked?.toISOString(),
                });
                activeCount++; // Still considered active
                continue;
            }

            const result = await this.verifyUserStatus(user);
            if (result.status === 'active') {
                activeCount++;
            } else if (result.status === 'error') {
                // Transient failure: user stays active; re-verified next run.
                errorCount++;
            } else {
                inactiveCount++;
            }
            // Brief pause to be nice to API
            await new Promise(r => setTimeout(r, 200));
        }

        console.log(`[UserVerification] verifyAllUserStatuses: total=${users.length}, skipped=${skipCount}, active=${activeCount}, inactive=${inactiveCount}, awaitingReconnect=${awaitingReconnect}, errors=${errorCount}`);

        return {
            total: users.length,
            skipped: skipCount,
            active: activeCount,
            /** Includes `awaitingReconnect` and inactive accounts, which are not checked. */
            inactive: inactiveCount,
            errors: errorCount,
            awaitingReconnect,
        };
    }
}

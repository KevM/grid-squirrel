import { assertTeslaConnection } from './tesla-refresh-outcome';
import type jwt from 'jsonwebtoken';
import { checkCallbackToken } from './tesla-id-token';
import { TeslaTokenRepo } from './tesla-token-repo';
import { SiteRepo } from './site-repo';
import { UserRepo, type MemberConnectSession } from './user-repo';
import {
    TeslaClient,
    TeslaClientConfig,
    TeslaRegionError,
    type FleetProduct,
} from './tesla-client';
import { Importer } from './importer';
import { isUniqueViolation } from './db';
import {
    TeslaTokenEndpointError,
    postToTeslaTokenEndpoint,
} from './tesla-token-endpoint';
import { parseRefreshedTokens } from './tesla-auth';
import { DEFAULT_FLEET_BASE_URL } from './tesla-region';
import { homeReadMode } from './home-membership-access';
import { siteMembershipEnabled } from './site-membership-flag';
import { isArchiveErasurePending } from './history-archive/paused-alias';
import { SiteMembershipService } from './site-membership-service';
import { LEGACY_TESLA_APP, teslaAppCredentials, type TeslaAppId } from './tesla-apps';
import { accountFingerprint, errorFields, logEvent } from './observability';


export interface TeslaCallbackParams {
    code: string;
    state: string;
    savedState: string;
    savedNonce: string;
    callbackUrl: string;
    /** The Tesla app the login attempt consented through; absent means the original app. */
    teslaApp?: TeslaAppId;
    /** Defaults to true. When false, a login with no existing account returns `no-account` and writes nothing. */
    createAccount?: boolean;
    /** Only for a verified connect session, never a plain Tesla sign-in. */
    attachToMember?: MemberConnectSession;
    /** Optional gate called after resolving `userId` and before writing tokens or syncing sites. Return false to abort with `refused`. */
    beforePersist?: (resolved: { userId: string; accountExists: boolean }) => Promise<boolean>;
}

// The documented /token response. Declared once so the injected `tokenExchange`
// seam and the parsed body cannot drift apart.
export interface ExchangedTokens {
    id_token: string;
    access_token: string;
    refresh_token: string;
    expires_in: number;
}

/**
 * Narrow the /token response the exchange path consumes.
 *
 * The twin of parseRefreshedTokens, which already covers `access_token` and
 * `refresh_token` and is called first so the two paths cannot drift. This adds
 * the two exchange-only fields: `id_token`, without which there is nothing to
 * verify, and `expires_in`, whose absence is the failure that reached the DB as
 * `NaN`. `pg` serialises NaN as the *string* "NaN" (pg/lib/utils.js:69), which
 * Postgres rejects for `"User"."token_expires_at" BIGINT` — so a missing
 * `expires_in` produced a silent-but-total login failure: the catch around the
 * DB writes swallowed the rejection and the callback still returned success.
 *
 * Non-finite numbers are rejected as well as non-numbers, because a NaN from a
 * `Number()`-style coercion is just as unusable as a string and `typeof` alone
 * would let it through.
 *
 * The messages are fixed templates, never an interpolation of the payload:
 * see the same rule in parseRefreshedTokens and DesignDecisions.md section 5.
 */
function parseExchangedTokens(payload: unknown): ExchangedTokens {
    const { access_token, refresh_token } = parseRefreshedTokens(payload);

    const { id_token, expires_in } = payload as Record<string, unknown>;
    if (typeof id_token !== 'string' || id_token === '') {
        throw new Error('Tesla token response did not include a non-empty string id_token');
    }
    if (typeof expires_in !== 'number' || !Number.isFinite(expires_in)) {
        throw new Error('Tesla token response did not include a finite numeric expires_in');
    }

    return { id_token, access_token, refresh_token, expires_in };
}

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

export type TeslaCallbackResult =
    | { status: 'state-mismatch' }
    | { status: 'token-exchange-failed'; statusCode: number }
    | { status: 'invalid-id-token' }
    | { status: 'nonce-mismatch' }
    | { status: 'registration-paused' }
    | { status: 'db-error' }
    // The login's email belongs to an account keyed by a different Tesla
    // subject. Nothing was written and no session may be issued.
    | { status: 'identity-conflict' }
    // A brand-new account whose Fleet product list loaded but holds no energy
    // product. Nothing was stored: no User row, no tokens, no session.
    | { status: 'no-energy-products' }
    // `createAccount: false` and no account exists for this login. Nothing was
    // written and no session may be issued.
    | { status: 'no-account' }
    // The invite-first connect session expired or was revoked before credentials
    // were attached. Nothing was written and no session may be issued.
    | { status: 'stale-session' }
    // Caller's `beforePersist` gate refused the resolved account. Nothing was
    // written and no session may be issued.
    | { status: 'refused'; userId: string }
    | {
        status: 'fleet-api-failed';
        reason: 'region' | 'upstream' | 'sites';
      }
    | {
        status: 'success';
        userId: string;
        siteIds: string[];
        archivePending?: boolean;
        noEnergyProducts?: boolean;
        roles: string[];
      };

export interface TeslaAuthServiceDeps {
    userRepo?: UserRepo;
    siteRepo?: SiteRepo;
    teslaTokenRepo?: TeslaTokenRepo;
    teslaClientCreator?: (config: TeslaClientConfig) => TeslaClient;
    importerCreator?: (client: TeslaClient) => Pick<Importer, 'ensureSite'>;
    tokenExchange?: (code: string, callbackUrl: string) => Promise<ExchangedTokens>;
    verifyIdToken?: (token: string) => Promise<jwt.JwtPayload>;
}

// Both token-exchange failure paths run through here, so the invariant holds in
// one direction only *for the pair*: anything that is not an HTTP error we
// actually received (a null status from a network failure, or an unexpected
// 3xx/1xx) becomes a 502 rather than being echoed into NextResponse.json's
// `status` option. The helper's contract makes the returned-response path 4xx
// today, so this is not a live bug — it is the guard that keeps a future helper
// change from emitting `NextResponse.json(..., { status: 302 })`.
function toUpstreamStatus(status: number | null): number {
    return status !== null && status >= 400 ? status : 502;
}

export class TeslaAuthService {
    constructor(private deps: TeslaAuthServiceDeps = {}) {}

    async handleTeslaCallback(params: TeslaCallbackParams): Promise<TeslaCallbackResult> {
        const { code, state, savedState, savedNonce, callbackUrl } = params;
        const teslaApp = params.teslaApp ?? LEGACY_TESLA_APP;

        if (state !== savedState) {
            return { status: 'state-mismatch' };
        }

        // Exchange Token
        let authData: ExchangedTokens;
        if (this.deps.tokenExchange) {
            authData = await this.deps.tokenExchange(code, callbackUrl);
        } else {
            let tokenResponse: Response;
            try {
                // Tesla documents fleet-auth as the required host for
                // server-to-server /token calls; see tesla-token-endpoint.ts
                // for the fallback policy.
                const { clientId, clientSecret } = teslaAppCredentials(teslaApp);
                const exchange = await postToTeslaTokenEndpoint({
                    client_id: clientId,
                    client_secret: clientSecret,
                    audience: DEFAULT_FLEET_BASE_URL,
                    redirect_uri: callbackUrl,
                    grant_type: 'authorization_code',
                    code,
                });
                tokenResponse = exchange.response;
            } catch (err) {
                // Every Tesla host failed. Without this catch the error escapes
                // handleTeslaCallback, and src/app/auth/tesla-callback/route.ts
                // rethrows it on the web path — converting today's clean 503
                // token-exchange-failed response into a raw 500.
                if (!(err instanceof TeslaTokenEndpointError)) throw err;
                console.error('[TeslaAuthService] Token exchange failed on all hosts:', err.message);
                return { status: 'token-exchange-failed', statusCode: toUpstreamStatus(err.status) };
            }

            if (!tokenResponse.ok) {
                return { status: 'token-exchange-failed', statusCode: toUpstreamStatus(tokenResponse.status) };
            }

            try {
                authData = parseExchangedTokens(await tokenResponse.json());
            } catch (err) {
                // A 2xx body we cannot use is an upstream fault, so report it as
                // an exchange failure at 502 rather than letting the error
                // escape: route.ts rethrows anything that leaves
                // handleTeslaCallback on the web path, and a malformed JSON body
                // or a missing `expires_in` must not become a raw 500. Failing
                // here is the point — the previous code assigned `response.json()`
                // (typed `any`) straight into the declared shape, so a 200
                // without `expires_in` reached tokenExpiresAt as NaN, was
                // rejected by Postgres as the string "NaN", had that rejection
                // swallowed by the catch around the DB writes below, and then
                // returned success with siteIds: [] — no cookie, no error.
                console.error('[TeslaAuthService] Token exchange returned a malformed 2xx response:', err);
                return { status: 'token-exchange-failed', statusCode: toUpstreamStatus(null) };
            }
        }

        const checked = await checkCallbackToken(authData.id_token, teslaApp, savedNonce, this.deps.verifyIdToken);
        if (checked.status !== 'checked') return checked;
        const { decoded, signatureVerified } = checked;

        // Setup Repos / services
        const userRepo = this.deps.userRepo || new UserRepo();
        const siteRepo = this.deps.siteRepo || new SiteRepo();

        const refreshIdentity: { userId?: string } = {};
        const teslaClientConfig: TeslaClientConfig = {
            accessToken: authData.access_token,
            beforeRequest: async () => {
                if (!refreshIdentity.userId) return;
                const current = await userRepo.getTokens(refreshIdentity.userId);
                assertTeslaConnection(current);
                return current;
            },
            refreshToken: authData.refresh_token,
            tokenRefreshHandler: async suppliedRefresh => {
                // Before identity verification there is no safe account row to
                // update. Never silently rotate the fresh login grant in memory.
                if (!refreshIdentity.userId) throw new Error('Tesla login identity is not established for refresh');
                const repo = this.deps.teslaTokenRepo || new TeslaTokenRepo();
                return repo.getLockedUserRefreshHandler(refreshIdentity.userId).refreshHandler(suppliedRefresh);
            },
        };

        const client = this.deps.teslaClientCreator
            ? this.deps.teslaClientCreator(teslaClientConfig)
            : new TeslaClient(teslaClientConfig);

        // Non-NA accounts get 421 "user out of region" from the default host, so
        // find the account's regional host before any other Fleet call. If this
        // fails, the client still follows a 421's base URL on the calls below.
        try {
            await client.resolveRegion();
        } catch (e) {
            console.warn('[TeslaAuthService] Failed to resolve Tesla region; relying on 421 redirects:', e);
        }

        let userEmail: string | undefined;
        let userId: string | undefined;
        // The login's Tesla subject, set only when it is trustworthy (verified
        // signature, or confirmed by Fleet user info). It alone decides which
        // existing account this login may take over and is bound to that account.
        let trustedSubject: string | undefined;
        const tokenSubject = typeof decoded.sub === 'string' && decoded.sub !== '' ? decoded.sub : undefined;
        // Fail closed before any write: no credentials, memberships or session.
        const identityConflict = (
            loginId: string, existingId: string, stage: 'lookup' | 'unique-retry' | 'bind',
        ): TeslaCallbackResult => {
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
            candidateId: string, stage: 'lookup' | 'unique-retry',
        ): Promise<{ userId: string } | { conflict: TeslaCallbackResult }> => {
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

        let userInfo: { email?: string; id?: string; sub?: string; vault_uuid?: string } | null = null;
        let userInfoError: unknown;
        try {
            userInfo = await client.getUserInfo();
            if (userInfo) {
                userEmail = userInfo.email;
                if (userInfo.email) {
                    userId = userInfo.email;
                }
            }
        } catch (e) {
            userInfoError = e;
            console.error('[TeslaAuthService] Failed to fetch user info:', e);
        }

        if (signatureVerified) {
            if (!userEmail && decoded.email) {
                userEmail = decoded.email as string;
            }
            // The signature verified, so the token's subject is trusted.
            trustedSubject = tokenSubject;
            if (trustedSubject) {
                userId = trustedSubject;
            } else if (userEmail) {
                userId = userEmail;
            }
            // Reconcile to the account bound to this subject, or to an
            // adoptable account that owns this email (e.g. a legacy row keyed
            // by email from the pre-fix degraded path). The DB enforces one
            // User row per email (idx_user_tesla_email_lower), so adopting the
            // existing id prevents both account splitting and a unique
            // violation on the upsert below.
            if (userId) {
                const reconciled = await reconcileAccount(userId, 'lookup');
                if ('conflict' in reconciled) return reconciled.conflict;
                userId = reconciled.userId;
            }
        } else {
            // Degraded path (unpublished kid): getUserInfo() is MANDATORY!
            if (!userInfo || !userEmail) {
                if (userInfoError instanceof TeslaRegionError) {
                    return { status: 'fleet-api-failed', reason: 'region' };
                }
                console.error('[TeslaAuthService] Fallback auth failed: getUserInfo() call failed or returned no user email');
                return { status: 'invalid-id-token' };
            }

            // Consistency check 1: If unverified id_token has an email claim, require case-insensitive match with userInfo.email
            if (decoded.email && decoded.email.toLowerCase() !== userEmail.toLowerCase()) {
                console.error('[TeslaAuthService] Fallback auth failed: decoded.email mismatch with userInfo.email');
                return { status: 'invalid-id-token' };
            }

            // Consistency check 2: If userInfo exposes explicit sub/id (standard OIDC fields), require match with decoded.sub
            const userInfoExplicitSub = userInfo.sub ?? userInfo.id;
            if (decoded.sub && userInfoExplicitSub && decoded.sub !== userInfoExplicitSub) {
                console.error('[TeslaAuthService] Fallback auth failed: decoded.sub mismatch with userInfo.sub/id', {
                    decodedSub: decoded.sub,
                    userInfoExplicitSub
                });
                return { status: 'invalid-id-token' };
            }

            // Log-only check for vault_uuid to avoid false-positive lockouts if vault_uuid is in a different namespace
            if (decoded.sub && userInfo.vault_uuid && decoded.sub !== userInfo.vault_uuid) {
                console.warn('[TeslaAuthService] Note: decoded.sub does not match userInfo.vault_uuid (different ID namespaces)', {
                    decodedSub: decoded.sub,
                    vaultUuid: userInfo.vault_uuid
                });
            }

            // P2 FIX: Do NOT use an unverified decoded.sub without userInfo confirmation!
            // Only use decoded.sub if it was confirmed by userInfo (userInfoExplicitSub or vault_uuid).
            // Otherwise, reconcile via userRepo.getByTeslaEmail() to reuse the existing account ID and prevent account splitting.
            const isSubConfirmed = decoded.sub && (
                (userInfoExplicitSub && decoded.sub === userInfoExplicitSub) ||
                (userInfo.vault_uuid && decoded.sub === userInfo.vault_uuid)
            );

            // An unconfirmed sub is never trusted: it can neither adopt a
            // subject-keyed account nor be bound to one. Such a login is
            // identified by its authenticated email alone, which can reach
            // only an unbound legacy email-keyed account or a new one.
            if (isSubConfirmed && tokenSubject) trustedSubject = tokenSubject;
            const reconciled = await reconcileAccount(trustedSubject ?? userEmail, 'lookup');
            if ('conflict' in reconciled) return reconciled.conflict;
            userId = reconciled.userId;
        }

        if (!userId) {
            console.error('[TeslaAuthService] Could not establish user identity');
            return { status: 'invalid-id-token' };
        }

        const siteIds: string[] = [];
        let archivePending = false;
        let joinBlocked = false;
        let resolvedBeforeFiltering = false;
        let roles: string[] = [];

        const credentials = (targetUserId: string) => ({
            userId: targetUserId,
            teslaEmail: userEmail ?? null,
            accessToken: authData.access_token,
            refreshToken: authData.refresh_token,
            tokenExpiresAt: Date.now() + (authData.expires_in * 1000),
            fleetApiBaseUrl: client.getBaseUrl(),
            teslaSubject: trustedSubject ?? null,
            connectionClient: teslaApp,
        });

        let products: FleetProduct[] = [];
        let productsFetchedAt = new Date();
        let productsFetched = false;
        let productsError: unknown;
        const fetchProducts = async () => {
            console.log('[TeslaAuthService] Fetching products to ensure sites exist in DB...');
            productsFetchedAt = new Date();
            try {
                products = await client.getProducts();
                productsFetched = true;
            } catch (err) {
                productsError = err;
            }
        };

        // A brand-new account is only stored once we know it has an energy
        // product, so a Tesla account that owns none (for example after a
        // Powerwall changes hands) never leaves a User row or tokens behind. An
        // existing account is always stored, so it can still sign in to manage
        // or delete itself. A failed lookup is not "no products": it falls
        // through to the persist below so a rotated refresh token is kept.
        let accountExists: boolean;
        try {
            accountExists = Boolean(await userRepo.getById(userId));
        } catch (dbError) {
            console.error('[TeslaAuthService] Failed to look up the Tesla account:', dbError);
            return { status: 'db-error' };
        }
        // A login without a trusted subject may only create a new account. An
        // existing row with this id (one the email lookup did not reach) is
        // never written on its authority; the upsert enforces the same rule.
        if (accountExists && !trustedSubject) return identityConflict(userId, userId, 'lookup');
        let attachment = !accountExists && params.createAccount === false && trustedSubject
            && params.beforePersist && siteMembershipEnabled() ? params.attachToMember : undefined;
        if (attachment) {
            try {
                if (!await userRepo.canAttachFirstTeslaLogin(attachment.userId)) attachment = undefined;
            } catch (dbError) {
                console.error('[TeslaAuthService] Failed to check invite-first connect eligibility:', dbError);
                return { status: 'db-error' };
            }
        }
        if (!accountExists && params.createAccount === false && !attachment) return { status: 'no-account' };
        if (!accountExists) {
            await fetchProducts();
            if (productsFetched && !products.some(product => Boolean(product.energy_site_id))) {
                logEvent('info', 'tesla.sign-in.no-energy-products-not-stored', {
                    accountId: accountFingerprint(attachment?.userId ?? userId), productCount: products.length,
                });
                return { status: 'no-energy-products' };
            }
        }

        // Check caller refusal rules before writing tokens or syncing sites so a
        // refused callback cannot reconnect a disconnected Tesla account.
        if (attachment) userId = attachment.userId;
        if (params.beforePersist && !await params.beforePersist({ userId, accountExists: accountExists || !!attachment })) {
            return { status: 'refused', userId };
        }

        // Persist before any product import: a Fleet failure must not discard a
        // rotated refresh token, and it must not be reported as a successful login.
        try {
            let persisted: 'saved' | 'subject-conflict' | void = undefined;
            try {
                if (attachment) {
                    const attached = await userRepo.attachFirstTeslaLogin(credentials(userId), attachment);
                    if (attached === 'stale_session') return { status: 'stale-session' };
                    if (attached === 'subject-conflict') return identityConflict(trustedSubject ?? userId, userId, 'bind');
                    if (attached !== 'saved') return { status: 'no-account' };
                } else {
                    persisted = await userRepo.upsertOnTeslaAuth(credentials(userId));
                }
            } catch (err) {
                // idx_user_tesla_email_lower or idx_user_tesla_subject rejected the
                // insert: a concurrent login created or bound a row after our
                // lookup. Reconcile again under the same rules and retry once.
                if (!isUniqueViolation(err)) throw err;
                // A concurrent owner won. Never redirect the invited member's credentials to that account.
                if (attachment) return identityConflict(trustedSubject ?? userId, userId, 'bind');
                const reconciled = await reconcileAccount(trustedSubject ?? userEmail ?? userId, 'unique-retry');
                if ('conflict' in reconciled) return reconciled.conflict;
                if (reconciled.userId === userId) throw err;
                console.warn('[TeslaAuthService] Upsert hit a unique violation; adopting existing account:', {
                    existingAccountId: accountFingerprint(reconciled.userId)
                });
                userId = reconciled.userId;
                if (params.beforePersist && !await params.beforePersist({ userId, accountExists: true })) {
                    return { status: 'refused', userId };
                }
                persisted = await userRepo.upsertOnTeslaAuth(credentials(userId));
            }
            // The row was bound to another subject (or to one this login
            // cannot prove) between the lookup and the write; nothing changed.
            if (persisted === 'subject-conflict') return identityConflict(trustedSubject ?? userId, userId, 'bind');
        } catch (dbError) {
            if ((dbError as { code?: string } | null)?.code === 'GS001') return { status: 'registration-paused' };
            console.error('[TeslaAuthService] Failed to persist Tesla credentials:', dbError);
            return { status: 'db-error' };
        }

        refreshIdentity.userId = userId;
        let persistedBaseUrl = client.getBaseUrl();
        const storeLearnedBaseUrl = async () => {
            const learnedBaseUrl = client.getBaseUrl();
            if (learnedBaseUrl === persistedBaseUrl) return;
            try {
                await userRepo.setFleetApiBaseUrl(userId, learnedBaseUrl);
                persistedBaseUrl = learnedBaseUrl;
            } catch (err) {
                // Tokens are already stored; a later call re-learns the host.
                console.error('[TeslaAuthService] Failed to store learned Fleet host:', err);
            }
        };

        try {
            const userRow = await userRepo.getById(userId);
            roles = (userRow as { roles?: string[] } | null)?.roles ?? [];
        } catch (dbError) {
            console.error('[TeslaAuthService] Failed to load user roles:', dbError);
            return { status: 'db-error' };
        }

        if (accountExists) await fetchProducts();
        if (productsError !== undefined) {
            const err = productsError;
            const reason = err instanceof TeslaRegionError ? 'region' : 'upstream';
            console.error(`[TeslaAuthService] Failed to fetch Tesla products (${reason}):`, err);
            logEvent('warn', 'tesla.sign-in.products-failed', {
                reason, accountId: accountFingerprint(userId), adminContinues: roles.includes('admin'), ...errorFields(err),
            });
            // An admin needs access even when Fleet is unavailable or this
            // region's partner registration is missing.
            if (!roles.includes('admin')) {
                await storeLearnedBaseUrl();
                return { status: 'fleet-api-failed', reason };
            }
        }

        await storeLearnedBaseUrl();

        const importableProducts = products.filter(
            (product): product is FleetProduct & { energy_site_id: number } => Boolean(product.energy_site_id)
        );

        if (siteMembershipEnabled() && productsFetched) {
            const importer = this.deps.importerCreator
                ? this.deps.importerCreator(client)
                : new Importer(client);
            try {
                siteIds.push(...await new SiteMembershipService(client, importer).syncLogin(
                    userId, products, productsFetchedAt, () => { archivePending = true; }, () => { joinBlocked = true; }));
                if (homeReadMode()) {
                    // Tesla discovery can omit explicit members' systems or include
                    // revoked mappings. Both web and mobile get the current readable set.
                    // A successful reconciliation can leave zero visible systems after revocation.
                    resolvedBeforeFiltering = siteIds.length > 0;
                    const readable = await siteRepo.getSiteSummariesForUser(userId);
                    siteIds.splice(0, siteIds.length, ...readable.map(site => site.id));
                }
            } catch (err) {
                console.error('[TeslaAuthService] Failed to reconcile shared site memberships:', err);
                logEvent('warn', 'tesla.sign-in.membership-sync-failed', {
                    accountId: accountFingerprint(userId), productCount: products.length, ...errorFields(err),
                });
                return { status: 'fleet-api-failed', reason: 'sites' };
            }
        } else if (importableProducts.length > 0) {
            const importer = this.deps.importerCreator
                ? this.deps.importerCreator(client)
                : new Importer(client);

            for (const product of importableProducts) {
                const siteId = product.energy_site_id.toString();

                try {
                    await importer.ensureSite(siteId, userId);
                    await siteRepo.assignSiteToUser(siteId, userId);
                    siteIds.push(siteId);
                    console.log(`[TeslaAuthService] Linked site ${siteId} to account ${accountFingerprint(userId)}.`);
                } catch (err) {
                    if (isArchiveErasurePending(err)) {
                        archivePending = true;
                        continue;
                    }
                    console.error(`[TeslaAuthService] Failed to import/assign site ${siteId}:`, err);
                    logEvent('warn', 'tesla.sign-in.site-assign-failed', {
                        siteId, accountId: accountFingerprint(userId), ...errorFields(err),
                    });
                }
            }

        }

        if (productsFetched && !siteMembershipEnabled()) {
            // A later product can reveal a match after an earlier import succeeded.
            const listedIds = importableProducts.map(p => p.energy_site_id.toString());
            const paused = new Set(await siteRepo.pausedSiteIds(listedIds));
            if (paused.size) {
                archivePending = true;
                siteIds.splice(0, siteIds.length, ...siteIds.filter(id => !paused.has(id)));
            }
            await siteRepo.removeSitesMissingFromTesla(userId, listedIds, productsFetchedAt);
        }

        const siteSummary = {
            accountId: accountFingerprint(userId), productCount: products.length,
            importableCount: importableProducts.length, resolvedCount: siteIds.length,
            membershipEnabled: siteMembershipEnabled(),
        };
        if (!archivePending && !joinBlocked && !resolvedBeforeFiltering
            && importableProducts.length > 0 && siteIds.length === 0 && !roles.includes('admin')) {
            logEvent('warn', 'tesla.sign-in.no-sites', siteSummary);
            await storeLearnedBaseUrl();
            return { status: 'fleet-api-failed', reason: 'sites' };
        }

        logEvent('info', 'tesla.sign-in.sites-resolved', siteSummary);
        await storeLearnedBaseUrl();

        return {
            status: 'success',
            userId,
            siteIds,
            ...(productsFetched && importableProducts.length === 0 ? { noEnergyProducts: true } : {}),
            ...(archivePending ? { archivePending: true } : {}),
            roles
        };
    }
}

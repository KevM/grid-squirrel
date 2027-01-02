import { resolveLoginIdentity } from './tesla-login-identity';
import { assertTeslaConnection } from './tesla-refresh-outcome';
import type jwt from 'jsonwebtoken';
import { checkCallbackToken } from './tesla-id-token';
import { TeslaTokenRepo } from './tesla-token-repo';
import { SiteRepo } from './site-repo';
import * as accountOps from './user-repo';
import { type MemberConnectSession } from './user-repo';
import { TeslaClient } from './tesla-client';
import type { TeslaClientConfig } from './tesla-fleet-transport';
import { TeslaRegionError } from './tesla-fleet-errors';
import type { FleetProduct } from './tesla-fleet-contract';
import type { Importer } from './importer';
import { isUniqueViolation } from './db';
import { exchangeTeslaCode, type ExchangedTokens } from './tesla-code-exchange';
import { resolveLoginSites, type LoginSitesResult } from './tesla-login-sites';
export type { ExchangedTokens } from './tesla-code-exchange';
import { siteMembershipEnabled } from './site-membership-flag';
import { LEGACY_TESLA_APP, type TeslaAppId } from './tesla-apps';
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
    | LoginSitesResult;

export interface TeslaAuthServiceDeps {
    userRepo?: Pick<typeof accountOps,
        'getTokens' | 'getById' | 'getByTeslaEmail' | 'getByTeslaSubject' | 'canAttachFirstTeslaLogin'
        | 'attachFirstTeslaLogin' | 'upsertOnTeslaAuth' | 'setFleetApiBaseUrl'>;
    siteRepo?: SiteRepo;
    teslaTokenRepo?: TeslaTokenRepo;
    teslaClientCreator?: (config: TeslaClientConfig) => TeslaClient;
    importerCreator?: (client: TeslaClient) => Pick<Importer, 'ensureSite'>;
    tokenExchange?: (code: string, callbackUrl: string) => Promise<ExchangedTokens>;
    verifyIdToken?: (token: string) => Promise<jwt.JwtPayload>;
}

export class TeslaAuthService {
    constructor(private deps: TeslaAuthServiceDeps = {}) {}

    async handleTeslaCallback(params: TeslaCallbackParams): Promise<TeslaCallbackResult> {
        const { code, state, savedState, savedNonce, callbackUrl } = params;
        const teslaApp = params.teslaApp ?? LEGACY_TESLA_APP;

        if (state !== savedState) {
            return { status: 'state-mismatch' };
        }

        const exchange = this.deps.tokenExchange
            ? { status: 'exchanged' as const, tokens: await this.deps.tokenExchange(code, callbackUrl) }
            : await exchangeTeslaCode(code, callbackUrl, teslaApp);
        if (exchange.status !== 'exchanged') return exchange;
        const authData = exchange.tokens;

        const checked = await checkCallbackToken(authData.id_token, teslaApp, savedNonce, this.deps.verifyIdToken);
        if (checked.status !== 'checked') return checked;

        // Setup Repos / services
        const userRepo = this.deps.userRepo || accountOps;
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

        const identity = await resolveLoginIdentity(client, userRepo, checked);
        if (identity.status !== 'resolved') return identity;
        const { trustedSubject, userEmail, identityConflict } = identity;
        let userId = identity.userId;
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
                const reconciled = await identity.retryLookup();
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

        return resolveLoginSites({
            client, userId, roles, siteRepo, products, productsFetched, productsFetchedAt,
            importerCreator: this.deps.importerCreator, storeLearnedBaseUrl,
        });
    }
}

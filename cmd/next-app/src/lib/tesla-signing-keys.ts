import type jwt from 'jsonwebtoken';
import jwksClient from 'jwks-rsa';

const NTS_ISSUER = 'https://auth.tesla.com/oauth2/v3/nts';
const BASE_ISSUER = 'https://auth.tesla.com/oauth2/v3';

// Whitelist of allowed Tesla OAuth issuers.
// Typed as a non-empty tuple so it satisfies jsonwebtoken's VerifyOptions.issuer
// (string | [string, ...string[]]) while still supporting .includes().
export const ALLOWED_TESLA_ISSUERS: [string, ...string[]] = [
    NTS_ISSUER,
    BASE_ISSUER,
];

// Map issuer to its OIDC discovery endpoint. Each issuer publishes its own
// discovery document: the /nts issuer's jwks_uri (discovery/thirdparty/keys)
// holds different signing keys than the base /v3 JWKS, so the /nts suffix
// must be preserved or nts ID tokens fail kid lookup.
export function getDiscoveryEndpointFromIssuer(issuer: string): string | null {
    if (!issuer.includes('tesla.com')) {
        console.warn('[TeslaAuthService] Issuer not from Tesla domain:', issuer);
        return null;
    }
    return `${issuer.replace(/\/+$/, '')}/.well-known/openid-configuration`;
}

// Each Tesla issuer publishes its own key set (verified 2026-09-30):
//   /nts -> /oauth2/v3/discovery/thirdparty/keys   <- what Tesla actually issues
//   /v3  -> /oauth2/v3/discovery/keys
// A single hardcoded fallback previously resolved the base /v3 set for /nts
// tokens, so any transient discovery failure produced a guaranteed kid miss
// and silently downgraded ID token signature verification.
//
// A Map rather than an object literal: object indexing would return inherited
// members (e.g. 'constructor') for an unrecognised issuer. Unreachable today
// because verifyTeslaIdToken rejects any issuer outside ALLOWED_TESLA_ISSUERS
// before key lookup, but this path is security-critical and cheap to harden.
const FALLBACK_JWKS_URIS = new Map<string, string>([
    [NTS_ISSUER, 'https://auth.tesla.com/oauth2/v3/discovery/thirdparty/keys'],
    [BASE_ISSUER, 'https://auth.tesla.com/oauth2/v3/discovery/keys'],
]);

export function getFallbackJwksUri(issuer?: string): string {
    const defaultUri = FALLBACK_JWKS_URIS.get(NTS_ISSUER);
    if (!defaultUri) {
        throw new Error(`Missing JWKS fallback for ${NTS_ISSUER}`);
    }
    return (issuer ? FALLBACK_JWKS_URIS.get(issuer) : undefined) ?? defaultUri;
}

const DISCOVERY_CACHE_TTL_MS = 60 * 60 * 1000; // 1 hour
const DISCOVERY_TIMEOUT_MS = 5000;

const discoveryCache = new Map<string, { uri: string; fetchedAt: number }>();

// Discover the correct JWKS endpoint from OpenID Connect discovery, cached per
// issuer so steady-state logins avoid a network round-trip before the JWKS
// fetch. Cold-path timeouts live here and on the jwks client, not wrapped
// around the whole verification: a warm cache hit performs no network I/O and
// therefore cannot hang.
//
// Unbounded by design-but-bounded-in-practice: the only caller is
// getOrCreateJwksClient, whose issuer is gated by ALLOWED_TESLA_ISSUERS, so the
// key space is at most three entries. A Map rather than an object literal so an
// unrecognised issuer can never resolve to an inherited member (see the note on
// FALLBACK_JWKS_URIS above).
export async function getTeslaJwksUri(issuer?: string): Promise<string> {
    const cacheKey = issuer ?? 'default';
    const cached = discoveryCache.get(cacheKey);
    if (cached && Date.now() - cached.fetchedAt < DISCOVERY_CACHE_TTL_MS) {
        return cached.uri;
    }

    let discoveryUrl = 'https://auth.tesla.com/oauth2/v3/.well-known/openid-configuration';
    const discoveryFromIssuer = issuer ? getDiscoveryEndpointFromIssuer(issuer) : null;
    if (discoveryFromIssuer) {
        discoveryUrl = discoveryFromIssuer;
    }

    try {
        const response = await fetch(discoveryUrl, {
            method: 'GET',
            headers: { 'Accept': 'application/json' },
            signal: AbortSignal.timeout(DISCOVERY_TIMEOUT_MS),
        });

        if (response.ok) {
            const config = await response.json();
            if (typeof config?.jwks_uri === 'string') {
                discoveryCache.set(cacheKey, { uri: config.jwks_uri, fetchedAt: Date.now() });
                return config.jwks_uri;
            }
        } else {
            // warn, not error: every path below this point recovers — either by
            // reusing the cached URI or by using the issuer-aware fallback. A
            // discovery outage is expected to be survivable, so it must not page
            // whoever watches for error-level logs.
            console.warn('[TeslaAuthService] OIDC discovery failed with status', response.status);
        }
    } catch (e) {
        console.warn('[TeslaAuthService] OIDC discovery failed:', e);
    }

    // Note that the DISCOVERY_TIMEOUT_MS above lands here too: a *slow* discovery
    // is indistinguishable from a failed one once the signal aborts, so slow and
    // dead both fall through to the fallback below rather than propagating. That
    // is routine, not exceptional — this sits on the login critical path, and
    // there is no third option that keeps discovery on it. Both whitelisted
    // issuers appear in FALLBACK_JWKS_URIS, so the hardcoded URI names the right
    // key set either way and the login proceeds to the JWKS fetch.
    //
    // Discovery failed. Prefer a previously cached URI over any fallback, so a
    // transient failure does not downgrade us to a possibly different key set.
    if (cached) {
        console.warn('[TeslaAuthService] Discovery failed; reusing cached JWKS URI', cached.uri);
        return cached.uri;
    }

    const fallback = getFallbackJwksUri(issuer);
    console.warn('[TeslaAuthService] Discovery unavailable; using issuer-aware fallback:', fallback);
    return fallback;
}

type TeslaJwksClient = ReturnType<typeof jwksClient>;
const jwksClients = new Map<string, { uri: string; client: TeslaJwksClient }>();
const jwksClientRefreshes = new Map<string, Promise<TeslaJwksClient>>();

const JWKS_CACHE_MAX_AGE_MS = 10 * 60 * 1000;
// Availability vs security trade, documented upstream: when the JWKS endpoint
// is unreachable and cacheMaxAge has expired, keep serving the last known good
// key for this additional window instead of failing every login. The cost is
// that a rotated-and-compromised key stays trusted for up to
// JWKS_CACHE_MAX_AGE_MS + this, i.e. 70 minutes from the last *successful*
// fetch. That total is a deliberate bound on our tolerance for stale keys, not
// a prediction of Tesla's recovery time: the window does not grow if Tesla's
// JWKS stays down longer, it just stops helping.
// onStaleCacheFallback makes every degraded serve observable so a long outage
// cannot pass silently.
//
// The library measures the stale window as
// `Date.now() - fetchedAt < cacheMaxAge + cacheMaxAgeFallback`
// (node_modules/jwks-rsa/src/wrappers/cache.js), so cacheMaxAge is *not* merely
// a freshness target — it is added to the exposure. See DesignDecisions.md §5.
const JWKS_STALE_FALLBACK_MS = 60 * 60 * 1000;
// jwks-rsa defaults `timeout` to 30000ms. Cut 6x because this value sits on the
// login critical path: it is now the primary bound on a slow JWKS endpoint,
// replacing the 3s race that 2ca62ef ("prevent Vercel function timeout on slow
// JWKS calls") put around the whole verification. That race also leaked — its
// `finally` cleared the timer but not the in-flight request. Be precise about
// what improved: for this path the user-visible outcome did NOT change. A slow
// JWKS fetch still fails the login with `invalid-id-token`, exactly as the race
// did. Only the cause reported in the logs got better — a real JWKS error
// instead of a generic `Verification timeout`. The discovery path is the one
// that started succeeding (see getTeslaJwksUri's fallback).
const JWKS_REQUEST_TIMEOUT_MS = 5000;
// Equals jwks-rsa's own default (wrappers/rateLimit.js), so this constant changes
// no behavior today. Pinned explicitly anyway: this app's JWKS traffic is a
// handful of logins per hour, so the limiter is never the binding constraint and
// the value is insurance against a retry loop, not a tuned throughput figure.
// Stating it here means a future library default change cannot silently alter
// the ceiling.
const JWKS_REQUESTS_PER_MINUTE = 10;

async function getOrCreateJwksClient(issuer?: string): Promise<TeslaJwksClient> {
    const cacheKey = issuer ?? 'default';
    const inFlight = jwksClientRefreshes.get(cacheKey);
    if (inFlight) return inFlight;

    const refresh = getTeslaJwksUri(issuer).then(jwksUri => {
        const existing = jwksClients.get(cacheKey);
        // Keep the key cache and rate limiter alive across discovery refreshes
        // that return the same URI, including the cached-URI outage fallback.
        if (existing?.uri === jwksUri) return existing.client;
        const client = jwksClient({
            jwksUri,
            cache: true,
            cacheMaxEntries: 10,
            cacheMaxAge: JWKS_CACHE_MAX_AGE_MS,
            cacheMaxAgeFallback: JWKS_STALE_FALLBACK_MS,
            // jwks-rsa invokes this as onStaleCacheFallback(err, kid, key) and
            // only when the underlying failure carries isEndpointUnavailable, so
            // the log fires exclusively on the degraded-serve path.
            onStaleCacheFallback: (err: Error, kid: string | null | undefined) => {
                console.warn('[TeslaAuthService] Serving stale JWKS key; Tesla JWKS endpoint is unavailable', {
                    kid,
                    endpointError: err.message,
                });
            },
            rateLimit: true,
            jwksRequestsPerMinute: JWKS_REQUESTS_PER_MINUTE,
            timeout: JWKS_REQUEST_TIMEOUT_MS,
        });
        jwksClients.set(cacheKey, { uri: jwksUri, client });
        return client;
    });
    jwksClientRefreshes.set(cacheKey, refresh);
    try {
        return await refresh;
    } finally {
        jwksClientRefreshes.delete(cacheKey);
    }
}

/**
 * Reset the module-level JWKS client and OIDC discovery caches.
 *
 * Exported for deterministic tests only; production code has no legitimate use.
 */
export function __resetJwksClientForTests(): void {
    jwksClients.clear();
    jwksClientRefreshes.clear();
    discoveryCache.clear();
}

export class KidNotFoundError extends Error {
    constructor(public readonly kid?: string) {
        super(`Signing key ${kid ?? ''} not found in JWKS`);
        this.name = 'KidNotFoundError';
        if (Error.captureStackTrace) {
            Error.captureStackTrace(this, KidNotFoundError);
        }
    }
}

export function getTeslaSigningKeyWithIssuer(
    header: jwt.JwtHeader,
    issuer: string | undefined,
    callback: jwt.SigningKeyCallback
) {
    getOrCreateJwksClient(issuer)
        .then(
            (client) =>
                new Promise<string>((resolve, reject) => {
                    client.getSigningKey(
                        header.kid,
                        (err: Error | null, key?: { getPublicKey(): string }) => {
                            if (err) {
                                // jwks-rsa v4 throws SigningKeyNotFoundError from
                                // exactly two sites in JwksClient.getSigningKey
                                // (node_modules/jwks-rsa/src/JwksClient.js):
                                //
                                //   1. "Unable to find a signing key that matches
                                //      '<kid>'" - the kid is absent from the key
                                //      set. The cache wrapper memoizes per kid and
                                //      keeps no second-level key set, so reaching
                                //      here means it already re-fetched the full
                                //      JWKS: this is the genuinely-absent case.
                                //   2. "No KID specified and JWKS endpoint
                                //      returned more than 1 key" - the token header
                                //      carried no kid, so no key could be selected.
                                //      This does NOT mean the set lacks the kid.
                                //
                                // Both funnel into KidNotFoundError, and
                                // handleTeslaCallback treats that as "signature
                                // unverifiable" and takes a degraded path that
                                // bypasses signature verification. That is
                                // acceptable only while case 2 is unreachable: the
                                // id_token is minted by Tesla in a real
                                // authorization-code exchange over TLS, so an
                                // attacker cannot strip its kid. If that stops
                                // being true, this condition must be narrowed to
                                // the message in case 1 and case 2 must fail
                                // closed.
                                //
                                // Every other error (endpoint unreachable, rate
                                // limited) must NOT become KidNotFoundError, or an
                                // outage would quietly open the bypass. jwks-rsa
                                // never disguises a transport failure as
                                // SigningKeyNotFoundError, so this split is sound.
                                if (err.name === 'SigningKeyNotFoundError') {
                                    reject(new KidNotFoundError(header.kid));
                                    return;
                                }
                                console.error('[TeslaAuthService] JWKS lookup failed without a confirmed missing key', {
                                    kid: header.kid,
                                    errorName: err.name,
                                    message: err.message,
                                });
                                reject(err);
                                return;
                            }
                            if (!key) {
                                reject(new KidNotFoundError(header.kid));
                                return;
                            }
                            resolve(key.getPublicKey());
                        }
                    );
                })
        )
        .then((signingKey) => callback(null, signingKey))
        .catch((err: unknown) => callback(err instanceof Error ? err : new Error(String(err))));
}

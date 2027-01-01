import { generateKeyPairSync } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import jwt from 'jsonwebtoken';

vi.mock('jwks-rsa');

describe('getDiscoveryEndpointFromIssuer', () => {
    it('maps each Tesla issuer to its own OIDC discovery URL (the /nts issuer publishes a separate JWKS)', async () => {
        const { getDiscoveryEndpointFromIssuer } = await import('./tesla-signing-keys');
        expect(getDiscoveryEndpointFromIssuer('https://auth.tesla.com/oauth2/v3/nts'))
            .toBe('https://auth.tesla.com/oauth2/v3/nts/.well-known/openid-configuration');
        expect(getDiscoveryEndpointFromIssuer('https://auth.tesla.com/oauth2/v3'))
            .toBe('https://auth.tesla.com/oauth2/v3/.well-known/openid-configuration');
        expect(getDiscoveryEndpointFromIssuer('https://untrusted.com/oauth2/v3'))
            .toBeNull();
    });
});

describe('getFallbackJwksUri', () => {
    it('maps the /nts issuer to the third-party key set that actually publishes its kids', async () => {
        const { getFallbackJwksUri } = await import('./tesla-signing-keys');
        expect(getFallbackJwksUri('https://auth.tesla.com/oauth2/v3/nts'))
            .toBe('https://auth.tesla.com/oauth2/v3/discovery/thirdparty/keys');
    });

    it('maps the base /v3 issuer to its own key set', async () => {
        const { getFallbackJwksUri } = await import('./tesla-signing-keys');
        expect(getFallbackJwksUri('https://auth.tesla.com/oauth2/v3'))
            .toBe('https://auth.tesla.com/oauth2/v3/discovery/keys');
    });

    it('defaults an unknown or missing issuer to the third-party set, since Tesla issues /nts tokens', async () => {
        const { getFallbackJwksUri } = await import('./tesla-signing-keys');
        expect(getFallbackJwksUri('https://auth.tesla.com/oauth2/v9/unexpected'))
            .toBe('https://auth.tesla.com/oauth2/v3/discovery/thirdparty/keys');
        expect(getFallbackJwksUri(undefined))
            .toBe('https://auth.tesla.com/oauth2/v3/discovery/thirdparty/keys');
    });

    // Drift guard: adding an issuer to ALLOWED_TESLA_ISSUERS without a mapping
    // here would silently inherit the /nts default. This makes that visible.
    it('has an explicit mapping for every allowed Tesla issuer', async () => {
        const { ALLOWED_TESLA_ISSUERS, getFallbackJwksUri } = await import('./tesla-signing-keys');
        // Each allowed issuer must resolve to its own key set. An issuer with no
        // explicit mapping falls back to the /nts URI and would collide with it.
        // (Comparing against getFallbackJwksUri(undefined) does not work: /nts is
        // itself the default, so that assertion can never hold.)
        const uris = ALLOWED_TESLA_ISSUERS.map((issuer) => getFallbackJwksUri(issuer));
        expect(new Set(uris).size).toBe(uris.length);
    });
});

describe('getTeslaJwksUri fallback resolution', () => {
    // The call site is where the original bug lived. Testing only the pure
    // helper would still pass if a future edit bypassed it.
    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it('resolves the /nts key set for an /nts token when discovery fails', async () => {
        process.env.DEV_TESLA_CLIENT_ID = 'client-id-123';
        const { getTeslaJwksUri } = await import('./tesla-signing-keys');

        vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }));

        await expect(getTeslaJwksUri('https://auth.tesla.com/oauth2/v3/nts'))
            .resolves.toBe('https://auth.tesla.com/oauth2/v3/discovery/thirdparty/keys');
    });

    it('resolves the base key set for a base /v3 token when discovery fails', async () => {
        process.env.DEV_TESLA_CLIENT_ID = 'client-id-123';
        const { getTeslaJwksUri } = await import('./tesla-signing-keys');

        vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }));

        await expect(getTeslaJwksUri('https://auth.tesla.com/oauth2/v3'))
            .resolves.toBe('https://auth.tesla.com/oauth2/v3/discovery/keys');
    });
});

describe('verifyTeslaIdToken', () => {
    afterEach(async () => {
        vi.unstubAllGlobals();
        // getOrCreateJwksClient reuses its module-level client whenever the
        // issuer matches, so a stub installed here would otherwise become the
        // client a later test verifies against.
        const { __resetJwksClientForTests } = await import('./tesla-signing-keys');
        __resetJwksClientForTests();
    });

    it('rejects with KidNotFoundError (not a wrapped JsonWebTokenError) when the kid is absent from the JWKS', async () => {
        process.env.DEV_TESLA_CLIENT_ID = 'client-id-123';

        const jwksClient = (await import('jwks-rsa')).default;
        vi.mocked(jwksClient).mockReturnValue({
            getSigningKey: (kid: string | null | undefined, cb: (err: Error | null, key?: unknown) => void) => {
                const err = new Error(`Unable to find a signing key that matches '${kid}'`);
                err.name = 'SigningKeyNotFoundError';
                cb(err);
            }
        } as unknown as ReturnType<typeof jwksClient>);

        const fetchMock = vi.fn(async (url: RequestInfo | URL) => {
            if (String(url).includes('openid-configuration')) {
                return {
                    ok: true,
                    status: 200,
                    json: async () => ({
                        issuer: 'https://auth.tesla.com/oauth2/v3/nts',
                        jwks_uri: 'https://auth.tesla.com/oauth2/v3/discovery/thirdparty/keys'
                    })
                };
            }
            return {
                ok: true,
                status: 200,
                json: async () => ({ keys: [{ kid: 'someOtherKid', kty: 'RSA' }] })
            };
        });
        vi.stubGlobal('fetch', fetchMock);

        const { verifyTeslaIdToken } = await import('./tesla-id-token');

        const b64url = (obj: object) => Buffer.from(JSON.stringify(obj)).toString('base64url');
        const token = [
            b64url({ alg: 'RS256', kid: 'HgAhP6puiUWpjHH7YQ_Fcu7YoSI', typ: 'JWT' }),
            b64url({
                iss: 'https://auth.tesla.com/oauth2/v3/nts',
                aud: 'client-id-123',
                sub: 'sub-123',
                nonce: 'nonce-123',
                exp: Math.floor(Date.now() / 1000) + 3600
            }),
            Buffer.from('not-a-real-signature').toString('base64url')
        ].join('.');

        await expect(verifyTeslaIdToken(token, 'tesla:pwusage')).rejects.toSatisfy(
            (err: unknown) => err instanceof Error && err.name === 'KidNotFoundError'
        );

        // The /nts issuer must resolve to its own discovery document, whose
        // JWKS (discovery/thirdparty/keys) actually publishes the nts kids.
        expect(fetchMock).toHaveBeenCalledWith(
            'https://auth.tesla.com/oauth2/v3/nts/.well-known/openid-configuration',
            expect.anything()
        );
    });
});

describe('JWKS client lifecycle', () => {
    const base = 'https://auth.tesla.com/oauth2/v3';
    const nts = base + '/nts';
    const keys = generateKeyPairSync('rsa', { modulusLength: 2048 });

    beforeEach(async () => {
        (await import('./tesla-signing-keys')).__resetJwksClientForTests();
        vi.stubEnv('DEV_TESLA_CLIENT_ID', 'client-id-123');
    });
    afterEach(() => {
        vi.unstubAllGlobals();
        vi.unstubAllEnvs();
        vi.restoreAllMocks();
    });

    function token(issuer: string) {
        return jwt.sign({ sub: 's' }, keys.privateKey, {
            issuer, audience: 'client-id-123', algorithm: 'RS256', keyid: issuer, expiresIn: '1m',
        });
    }

    async function mockClients() {
        const factory = vi.mocked((await import('jwks-rsa')).default);
        factory.mockClear();
        const lookup = vi.fn();
        factory.mockImplementation(({ jwksUri }) => ({
            getSigningKey: (kid: string, callback: (error: null, key: { getPublicKey(): string }) => void) => {
                lookup(jwksUri, kid);
                callback(null, { getPublicKey: () => keys.publicKey.export({ type: 'spki', format: 'pem' }).toString() });
            },
        }) as unknown as ReturnType<typeof factory>);
        return { factory, lookup };
    }

    function discovery(uri: string) {
        return Response.json({ jwks_uri: uri });
    }

    it('keeps concurrent issuer lookups independent and reuses each issuer client', async () => {
        const { factory, lookup } = await mockClients();
        const { verifyTeslaIdToken } = await import('./tesla-id-token');
        const baseDiscovery = Promise.withResolvers<Response>();
        vi.stubGlobal('fetch', vi.fn((url: string) => url.startsWith(nts)
            ? Promise.resolve(discovery(nts + '/keys'))
            : baseDiscovery.promise));

        await verifyTeslaIdToken(token(nts), 'tesla:pwusage');
        const baseVerification = verifyTeslaIdToken(token(base), 'tesla:pwusage');
        await verifyTeslaIdToken(token(nts), 'tesla:pwusage');
        baseDiscovery.resolve(discovery(base + '/keys'));
        await baseVerification;
        await verifyTeslaIdToken(token(nts), 'tesla:pwusage');
        expect(lookup.mock.calls).toEqual([
            [nts + '/keys', nts], [nts + '/keys', nts], [base + '/keys', base], [nts + '/keys', nts],
        ]);
        expect(factory).toHaveBeenCalledTimes(2);
    });

    it('coalesces refreshes and retains the same key cache through unchanged or failed discovery', async () => {
        const { factory, lookup } = await mockClients();
        const { verifyTeslaIdToken } = await import('./tesla-id-token');
        let now = Date.now();
        vi.spyOn(Date, 'now').mockImplementation(() => now);
        const fetchDiscovery = vi.fn()
            .mockResolvedValueOnce(discovery(nts + '/keys'))
            .mockResolvedValueOnce(new Response(null, { status: 503 }))
            .mockResolvedValueOnce(discovery(nts + '/keys'))
            .mockResolvedValueOnce(discovery(nts + '/rotated-keys'));
        vi.stubGlobal('fetch', fetchDiscovery);

        await verifyTeslaIdToken(token(nts), 'tesla:pwusage');
        now += 60 * 60 * 1000;
        await Promise.all([verifyTeslaIdToken(token(nts), 'tesla:pwusage'), verifyTeslaIdToken(token(nts), 'tesla:pwusage')]);
        expect(fetchDiscovery).toHaveBeenCalledTimes(2);
        expect(factory).toHaveBeenCalledTimes(1);
        await verifyTeslaIdToken(token(nts), 'tesla:pwusage');
        expect(factory).toHaveBeenCalledTimes(1);
        now += 60 * 60 * 1000;
        await verifyTeslaIdToken(token(nts), 'tesla:pwusage');
        expect(fetchDiscovery).toHaveBeenCalledTimes(4);
        expect(factory).toHaveBeenCalledTimes(2);
        expect(lookup).toHaveBeenLastCalledWith(nts + '/rotated-keys', nts);
    });
});

describe('JWKS key lookup error mapping', () => {
    afterEach(async () => {
        vi.unstubAllGlobals();
        // This block installs a stub that always fails; without a reset it is
        // still the module-level client when a later test reuses the same
        // issuer, and that test silently verifies against this stub.
        const { __resetJwksClientForTests } = await import('./tesla-signing-keys');
        __resetJwksClientForTests();
    });

    async function verifyWithJwksError(errorName: string): Promise<Error> {
        process.env.DEV_TESLA_CLIENT_ID = 'client-id-123';
        const { __resetJwksClientForTests } = await import('./tesla-signing-keys');
        __resetJwksClientForTests();

        const jwksClient = (await import('jwks-rsa')).default;
        vi.mocked(jwksClient).mockReturnValue({
            getSigningKey: (_kid: string | null | undefined, cb: (err: Error | null, key?: unknown) => void) => {
                const err = new Error(`simulated ${errorName}`);
                err.name = errorName;
                cb(err);
            }
        } as unknown as ReturnType<typeof jwksClient>);

        vi.stubGlobal('fetch', vi.fn(async () => ({
            ok: true,
            status: 200,
            json: async () => ({ keys: [{ kid: 'other', kty: 'RSA' }] })
        })));

        const { verifyTeslaIdToken } = await import('./tesla-id-token');
        const b64url = (obj: object) => Buffer.from(JSON.stringify(obj)).toString('base64url');
        const token = [
            b64url({ alg: 'RS256', kid: 'unknown-kid', typ: 'JWT' }),
            b64url({
                iss: 'https://auth.tesla.com/oauth2/v3/nts',
                aud: 'client-id-123',
                sub: 'sub-123',
                nonce: 'nonce-123',
                exp: Math.floor(Date.now() / 1000) + 3600,
            }),
            Buffer.from('not-a-real-signature').toString('base64url'),
        ].join('.');

        try {
            await verifyTeslaIdToken(token, 'tesla:pwusage');
            throw new Error('expected verifyTeslaIdToken to reject');
        } catch (err) {
            return err as Error;
        }
    }

    it('maps SigningKeyNotFoundError to KidNotFoundError (key genuinely absent)', async () => {
        const err = await verifyWithJwksError('SigningKeyNotFoundError');
        expect(err.name).toBe('KidNotFoundError');
    });

    it('does NOT map an unreachable-endpoint error to KidNotFoundError, so the degraded signature-bypass path cannot trigger', async () => {
        const { KidNotFoundError } = await import('./tesla-signing-keys');
        const err = await verifyWithJwksError('JwksError');
        // jsonwebtoken re-wraps non-KidNotFoundError key-callback failures in a
        // plain JsonWebTokenError; verifyTeslaIdToken only re-surfaces
        // KidNotFoundError. So assert the security property rather than the
        // error's exact class: handleTeslaCallback treats KidNotFoundError (by
        // instanceof OR by name) as "signature unverifiable" and takes the
        // degraded path that bypasses signature verification. Anything else must
        // not reach that path.
        expect(err).not.toBeInstanceOf(KidNotFoundError);
        expect(err.name).not.toBe('KidNotFoundError');
        // The original cause is still recoverable from the message.
        expect(err.message).toContain('simulated JwksError');
    });

    it('does NOT map a rate-limit error to KidNotFoundError', async () => {
        const { KidNotFoundError } = await import('./tesla-signing-keys');
        const err = await verifyWithJwksError('JwksRateLimitError');
        expect(err).not.toBeInstanceOf(KidNotFoundError);
        expect(err.name).not.toBe('KidNotFoundError');
        expect(err.message).toContain('simulated JwksRateLimitError');
    });
});

describe('jwks client configuration', () => {
    // These blocks live at the top level, outside `describe('TeslaAuthService')`,
    // so they do not inherit that block's beforeEach. Reset mock call history
    // explicitly or `mock.calls[0]` below may refer to an earlier test.
    beforeEach(() => {
        vi.resetAllMocks();
    });

    afterEach(async () => {
        vi.unstubAllGlobals();
        // getTeslaJwksUri memoizes discovery per issuer, so a warm entry makes it
        // return without calling fetch. The `verifyTeslaIdToken` block asserts the
        // discovery document was fetched over the wire, and that assertion fails
        // whenever this block's caching test runs first. Reset here because this is
        // the block that CREATES the cache state, not the block at risk.
        const { __resetJwksClientForTests } = await import('./tesla-signing-keys');
        __resetJwksClientForTests();
    });

    it('opts into stale-key availability with observability, and sets explicit rate limit and timeout', async () => {
        const { __resetJwksClientForTests } = await import('./tesla-signing-keys');
        __resetJwksClientForTests();

        const jwksClient = (await import('jwks-rsa')).default;
        vi.mocked(jwksClient).mockReturnValue({
            getSigningKey: (_kid: string | null | undefined, cb: (err: Error | null, key?: unknown) => void) =>
                cb(new Error('unused')),
        } as unknown as ReturnType<typeof jwksClient>);

        vi.stubGlobal('fetch', vi.fn(async (url: RequestInfo | URL) => ({
            ok: true,
            status: 200,
            json: async () => String(url).includes('openid-configuration')
                ? {
                    issuer: 'https://auth.tesla.com/oauth2/v3/nts',
                    jwks_uri: 'https://auth.tesla.com/oauth2/v3/discovery/thirdparty/keys',
                }
                : { keys: [] },
        })));

        const { verifyTeslaIdToken } = await import('./tesla-id-token');
        const b64url = (obj: object) => Buffer.from(JSON.stringify(obj)).toString('base64url');
        const token = [
            b64url({ alg: 'RS256', kid: 'k', typ: 'JWT' }),
            b64url({
                iss: 'https://auth.tesla.com/oauth2/v3/nts',
                aud: 'client-id-123',
                sub: 's',
                nonce: 'n',
                exp: Math.floor(Date.now() / 1000) + 3600,
            }),
            Buffer.from('sig').toString('base64url'),
        ].join('.');
        await verifyTeslaIdToken(token, 'tesla:pwusage').catch(() => undefined);

        // Read the options through jwks-rsa's own `Options` type rather than an
        // untyped cast: a misnamed option would not typecheck here, so this
        // guards the option names and not just the call.
        const options = vi.mocked(jwksClient).mock.calls.at(-1)![0];
        expect(options.jwksUri).toBe('https://auth.tesla.com/oauth2/v3/discovery/thirdparty/keys');
        expect(options.cache).toBe(true);
        expect(typeof options.onStaleCacheFallback).toBe('function');
        expect(options.rateLimit).toBe(true);
        expect(options.jwksRequestsPerMinute).toBe(10);

        // Asserted against literal numbers, never against the constants they
        // came from: importing JWKS_STALE_FALLBACK_MS and asserting it equals
        // itself is vacuous, and that is exactly how these three went unpinned
        // through a whole branch. Set JWKS_STALE_FALLBACK_MS to ten days and
        // this test file stayed green, because the previous assertions here were
        // `toBeGreaterThan(0)` on two of them and none at all on cacheMaxAge.
        //
        // cacheMaxAge is the one that matters most and had no assertion: the
        // library measures staleness as `cacheMaxAge + cacheMaxAgeFallback`
        // (wrappers/cache.js), so cacheMaxAge is *added to* the stale-key
        // exposure rather than merely being a freshness target. 10 + 60 = 70
        // minutes from the last successful fetch. DesignDecisions.md §5 spends a
        // paragraph on that sum ("Do not 'tune' cacheMaxAge without re-reading
        // this paragraph"); these are the numbers that paragraph is about.
        expect(options.cacheMaxAge).toBe(10 * 60 * 1000);
        expect(options.cacheMaxAgeFallback).toBe(60 * 60 * 1000);
        expect(options.timeout).toBe(5 * 1000);
    });

    it('caches discovery per issuer so steady-state logins skip the round-trip', async () => {
        const { __resetJwksClientForTests } = await import('./tesla-signing-keys');
        __resetJwksClientForTests();

        const jwksClient = (await import('jwks-rsa')).default;
        vi.mocked(jwksClient).mockReturnValue({
            getSigningKey: (_kid: string | null | undefined, cb: (err: Error | null, key?: unknown) => void) =>
                cb(new Error('unused')),
        } as unknown as ReturnType<typeof jwksClient>);

        const discoveryFetch = vi.fn(async () => ({
            ok: true,
            status: 200,
            json: async () => ({
                issuer: 'https://auth.tesla.com/oauth2/v3/nts',
                jwks_uri: 'https://auth.tesla.com/oauth2/v3/discovery/thirdparty/keys',
            }),
        }));
        vi.stubGlobal('fetch', discoveryFetch);

        const { getTeslaJwksUri } = await import('./tesla-signing-keys');
        const first = await getTeslaJwksUri('https://auth.tesla.com/oauth2/v3/nts');
        const second = await getTeslaJwksUri('https://auth.tesla.com/oauth2/v3/nts');

        expect(first).toBe('https://auth.tesla.com/oauth2/v3/discovery/thirdparty/keys');
        expect(second).toBe(first);
        expect(discoveryFetch).toHaveBeenCalledTimes(1);
    });

    it('reuses the cached discovery URI when discovery later fails, instead of downgrading to the fallback key set', async () => {
        const { __resetJwksClientForTests, getTeslaJwksUri, getFallbackJwksUri } =
            await import('./tesla-signing-keys');
        __resetJwksClientForTests();

        // Base /v3 issuer, not /nts. For /nts the fallback and the real
        // discovered jwks_uri are the same string, so a test on /nts would still
        // pass with the reuse branch deleted. Here they differ: discovery is
        // stubbed to resolve to the thirdparty key set while this issuer's
        // hardcoded fallback is .../discovery/keys. Returning the fallback would
        // therefore be a different key set, which is exactly the silent
        // downgrade this branch exists to prevent.
        const issuer = 'https://auth.tesla.com/oauth2/v3';
        const fallbackUri = getFallbackJwksUri(issuer);
        const discoveredUri = 'https://auth.tesla.com/oauth2/v3/discovery/thirdparty/keys';
        expect(discoveredUri).not.toBe(fallbackUri);

        let discoveryUp = true;
        vi.stubGlobal('fetch', vi.fn(async () => (
            discoveryUp
                ? { ok: true, status: 200, json: async () => ({ issuer, jwks_uri: discoveredUri }) }
                : { ok: false, status: 503 }
        )));

        // Move the clock past DISCOVERY_CACHE_TTL_MS instead of waiting it out,
        // so the warm-cache short-circuit cannot return early and skip the
        // branch under test.
        let now = 1_700_000_000_000;
        const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => now);
        try {
            await expect(getTeslaJwksUri(issuer)).resolves.toBe(discoveredUri);

            discoveryUp = false;
            now += 61 * 60 * 1000;

            const reused = await getTeslaJwksUri(issuer);
            expect(reused).toBe(discoveredUri);
            expect(reused).not.toBe(fallbackUri);
        } finally {
            nowSpy.mockRestore();
        }
    });
});

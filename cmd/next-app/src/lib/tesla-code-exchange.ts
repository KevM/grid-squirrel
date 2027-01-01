import {
    TeslaTokenEndpointError,
    postToTeslaTokenEndpoint,
} from './tesla-token-endpoint';
import { parseRefreshedTokens } from './tesla-auth';
import { DEFAULT_FLEET_BASE_URL } from './tesla-region';
import { teslaAppCredentials, type TeslaAppId } from './tesla-apps';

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

export async function exchangeTeslaCode(
    code: string, callbackUrl: string, teslaApp: TeslaAppId,
): Promise<{ status: 'exchanged'; tokens: ExchangedTokens } | { status: 'token-exchange-failed'; statusCode: number }> {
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
        return { status: 'exchanged', tokens: parseExchangedTokens(await tokenResponse.json()) };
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

import jwt from 'jsonwebtoken';
import { teslaAppClientId, type TeslaAppId } from './tesla-apps';
import { ALLOWED_TESLA_ISSUERS, KidNotFoundError, getTeslaSigningKeyWithIssuer } from './tesla-signing-keys';

export async function verifyTeslaIdToken(token: string, app: TeslaAppId): Promise<jwt.JwtPayload> {
    return new Promise((resolve, reject) => {
        const decoded = jwt.decode(token, { complete: true }) as jwt.Jwt | null;
        if (decoded) {
            console.log('[TeslaAuthService] ID Token header:', decoded.header);
            const payload = decoded.payload as Record<string, unknown>;
            console.log('[TeslaAuthService] ID Token payload claims:', {
                iss: payload?.iss,
                aud: payload?.aud,
                sub: payload?.sub,
                nonce: payload?.nonce
            });

            const issuer = payload?.iss as string | undefined;
            if (issuer && !ALLOWED_TESLA_ISSUERS.includes(issuer)) {
                console.error('[TeslaAuthService] Token issuer not in whitelist:', issuer);
                reject(new Error(`Invalid token issuer: ${issuer}`));
                return;
            }
        }
        console.log('[TeslaAuthService] Expected audience (client_id):', teslaAppClientId(app));

        const tokenIssuer = (decoded?.payload as Record<string, unknown>)?.iss as string | undefined;

        // jsonwebtoken re-wraps key-callback errors in a plain JsonWebTokenError,
        // keeping only the message. Capture the original error so a
        // KidNotFoundError survives to handleTeslaCallback's degraded path.
        let keyLookupError: Error | undefined;

        jwt.verify(
            token,
            (header, callback) => getTeslaSigningKeyWithIssuer(header, tokenIssuer, (err, key) => {
                if (err) {
                    keyLookupError = err;
                }
                callback(err, key);
            }),
            {
                algorithms: ['RS256'],
                // undefined (client id unset) makes jsonwebtoken skip the audience check;
                // requireEnv would make an optional check mandatory.
                audience: teslaAppClientId(app),
                clockTolerance: 10,
                issuer: ALLOWED_TESLA_ISSUERS
            },
            (err, decoded) => {
                if (err) {
                    const rejection = keyLookupError instanceof KidNotFoundError ? keyLookupError : err;
                    console.error('[TeslaAuthService] JWT verification error:', {
                        name: rejection.name,
                        message: rejection.message
                    });
                    return reject(rejection);
                }
                resolve(decoded as jwt.JwtPayload);
            }
        );
    });
}

// The callback still requires Fleet identity confirmation for unsigned claims.
export async function checkCallbackToken(
    token: string,
    teslaApp: TeslaAppId,
    savedNonce: string,
    verifyIdToken?: (token: string) => Promise<jwt.JwtPayload>,
): Promise<
    | { status: 'invalid-id-token' | 'nonce-mismatch' }
    | { status: 'checked'; decoded: jwt.JwtPayload; signatureVerified: boolean }
> {
    let decoded: jwt.JwtPayload;
    let signatureVerified = false;
    try {
        if (verifyIdToken) {
            decoded = await verifyIdToken(token);
            signatureVerified = true;
        } else {
            // No outer timeout race here: timeouts belong on the individual
            // requests. Note that a warm *discovery* cache skips only the
            // discovery fetch — a cold JWKS fetch can still take up to
            // JWKS_REQUEST_TIMEOUT_MS — so "cached" is not a guarantee that
            // this call cannot block. What the removal buys is accuracy, not
            // speed: a slow response now surfaces as the real discovery or
            // JWKS error instead of a generic timeout. In the logs that is
            // unambiguous; the login itself still fails with
            // `invalid-id-token` on a slow JWKS fetch, and still succeeds
            // on a slow or failed discovery, via getTeslaJwksUri's fallback.
            decoded = await verifyTeslaIdToken(token, teslaApp);
            signatureVerified = true;
            console.log('[TeslaAuthService] ID Token signature verified successfully');
        }
    } catch (err) {
        const isKidNotFound = err instanceof KidNotFoundError || (err instanceof Error && err.name === 'KidNotFoundError');
        if (!isKidNotFound) {
            console.error('[TeslaAuthService] ID Token verification failed with critical error (not KidNotFoundError):', err);
            return { status: 'invalid-id-token' };
        }

        console.warn('[TeslaAuthService] ID Token signature check bypassed due to unpublished Tesla kid (KidNotFoundError). Falling back to claims verification & authenticated TLS getUserInfo API call.');

        const decodedUnsafe = jwt.decode(token) as jwt.JwtPayload | null;
        if (!decodedUnsafe) {
            console.error('[TeslaAuthService] Could not decode ID token in fallback path');
            return { status: 'invalid-id-token' };
        }

        // Manually enforce claims in fallback path: iss, aud, exp
        const nowSeconds = Math.floor(Date.now() / 1000);

        // Check issuer
        const tokenIss = decodedUnsafe.iss as string | undefined;
        if (!tokenIss || !ALLOWED_TESLA_ISSUERS.includes(tokenIss)) {
            console.error('[TeslaAuthService] Fallback claims check failed: invalid issuer', tokenIss);
            return { status: 'invalid-id-token' };
        }

        // Check audience if configured
        const expectedAud = teslaAppClientId(teslaApp);
        if (expectedAud) {
            const tokenAud = decodedUnsafe.aud;
            const audMatch = Array.isArray(tokenAud) ? tokenAud.includes(expectedAud) : tokenAud === expectedAud;
            if (!audMatch) {
                console.error('[TeslaAuthService] Fallback claims check failed: audience mismatch', { tokenAud, expectedAud });
                return { status: 'invalid-id-token' };
            }
        }

        // Check expiration (with 10s clock tolerance)
        const tokenExp = decodedUnsafe.exp as number | undefined;
        if (!tokenExp || (tokenExp + 10) < nowSeconds) {
            console.error('[TeslaAuthService] Fallback claims check failed: token expired', { tokenExp, nowSeconds });
            return { status: 'invalid-id-token' };
        }

        decoded = decodedUnsafe;
    }

    if (decoded.nonce !== savedNonce) {
        return { status: 'nonce-mismatch' };
    }

    if (signatureVerified) {
        console.log('[TeslaAuthService] Authentication: signature verified + nonce validated');
    } else {
        console.warn('[TeslaAuthService] Authentication: degraded path (unpublished kid); nonce & claims validated, enforcing getUserInfo TLS API check');
    }
    return { status: 'checked', decoded, signatureVerified };
}

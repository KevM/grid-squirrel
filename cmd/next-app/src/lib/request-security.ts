/**
 * Whether a cookie set in response to this request must carry `Secure`.
 *
 * `NODE_ENV` alone is not enough: a TLS deployment that is not built as
 * production would otherwise issue an insecure session cookie. Trust the
 * proxy's forwarded protocol when present, fall back to the parsed request URL,
 * and leave plain-HTTP local development working.
 */
export function isSecureRequest(request: Pick<Request, 'headers' | 'url'>): boolean {
    if (process.env.NODE_ENV === 'production') return true;

    const forwardedProto = request.headers.get('x-forwarded-proto')?.split(',', 1)[0]?.trim().toLowerCase();
    return forwardedProto === 'https' || new URL(request.url).protocol === 'https:';
}

/**
 * Whether a browser's Origin names this app. Outside production, `DEV_PUBLIC_ORIGIN`
 * also counts: behind an HTTPS front such as Tailscale Serve, the dev server sees its
 * own address as localhost.
 */
export function isOwnOrigin(origin: string, requestOrigin: string): boolean {
    if (origin === requestOrigin) return true;
    if (process.env.NODE_ENV === 'production') return false;
    return origin === process.env.DEV_PUBLIC_ORIGIN?.trim().replace(/\/+$/, '');
}

/**
 * CSRF defense in depth for cookie-authenticated writes. An absent Origin is allowed
 * because URLSession requests from the iOS app may omit it.
 */
export function isCrossOriginRequest(request: Request & { nextUrl?: { origin: string } }): boolean {
    const origin = request.headers.get('origin');
    if (origin) {
        try {
            if (!isOwnOrigin(new URL(origin).origin, request.nextUrl?.origin ?? new URL(request.url).origin)) return true;
        } catch {
            return true;
        }
    }
    return request.headers.get('sec-fetch-site')?.toLowerCase() === 'cross-site';
}

/** Browser-only administrative writes must include an explicit trusted origin. */
export function isTrustedAdminWrite(request: Request): boolean {
    return !!request.headers.get('origin') && !isCrossOriginRequest(request);
}

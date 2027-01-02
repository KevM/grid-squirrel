/** Configuration only. Never let request credentials or a request host choose a deployed origin. */
export function configuredOrigin(raw: string | undefined): string | null {
    const configured = raw?.trim();
    if (!configured) return null;
    const production = process.env.NODE_ENV === 'production';
    try {
        const url = new URL(configured);
        if (url.username || url.password) return null;
        if (url.protocol === 'https:' || (!production && url.protocol === 'http:')) return url.origin;
    } catch {
        // Treat invalid configuration like a missing origin.
    }
    return null;
}

export function endpoint(siteId: string, path: string) {
    return `/api/site/${encodeURIComponent(siteId)}/ev-calendar/${path}`;
}

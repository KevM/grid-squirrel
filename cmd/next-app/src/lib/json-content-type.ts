/** Require the exact JSON media type, allowing parameters such as charset. */
export function isJsonContentType(request: Pick<Request, 'headers'>): boolean {
    return request.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase() === 'application/json';
}

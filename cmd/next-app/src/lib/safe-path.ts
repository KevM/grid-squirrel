/**
 * A same-site path, or null. Browsers drop tabs and newlines inside a URL and read `\` as `/`, so
 * `/\evil.example`, `//evil.example` and `/<tab>/evil.example` all leave the site; refuse any
 * backslash or control character as well as a leading `//`.
 */
export function sameSitePath(value: string | null | undefined): string | null {
    if (!value || !value.startsWith('/') || value.startsWith('//')) return null;
    if (/[\\\u0000-\u001f\u007f]/.test(value)) return null;
    return value;
}

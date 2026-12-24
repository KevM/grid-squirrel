import { describe, expect, it } from 'vitest';
import { NextRequest } from 'next/server';
import { GET, POST } from './route';

const ORIGIN = 'https://pwusage.test';

function logoutRequest(method: 'GET' | 'POST', headers: Record<string, string> = {}, body = ''): NextRequest {
    return new NextRequest(`${ORIGIN}/logout`, {
        method,
        headers: { cookie: 'site_auth=session-token', ...headers },
        ...(method === 'POST' ? { body } : {}),
    });
}

const FORM_HEADERS = {
    origin: ORIGIN,
    'sec-fetch-site': 'same-origin',
    'content-type': 'application/x-www-form-urlencoded',
};

/** The Set-Cookie header that would clear the session, if the response sent one. */
function sessionCookieHeader(response: Response): string | undefined {
    return response.headers.getSetCookie().find(cookie => cookie.startsWith('site_auth='));
}

function expectSessionCleared(response: Response): void {
    const header = sessionCookieHeader(response);
    expect(header).toBeDefined();
    expect(header).toMatch(/^site_auth=;/);
    expect(header).toMatch(/Max-Age=0/i);
    expect(header).toMatch(/Path=\//i);
}

describe('/logout', () => {
    it('does not sign out on GET, so links, prefetches and images cannot end a session', async () => {
        const response = await GET();
        expect(response.status).toBe(405);
        expect(response.headers.get('allow')).toBe('POST');
        expect(sessionCookieHeader(response)).toBeUndefined();
    });

    it.each([
        ['another Origin', { origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' }],
        ['a cross-site fetch without Origin', { 'sec-fetch-site': 'cross-site' }],
        ['an opaque origin without fetch metadata', { origin: 'null' }],
        ['an opaque cross-site form', { origin: 'null', 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate' }],
        ['an opaque sibling-site form', { origin: 'null', 'sec-fetch-site': 'same-site', 'sec-fetch-mode': 'navigate' }],
        ['an opaque fetch', { origin: 'null', 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'cors' }],
        ['a mismatched origin', { origin: 'https://evil.example', 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'navigate' }],
    ])('refuses a POST from %s and leaves the session intact', async (_label, headers) => {
        const response = await POST(logoutRequest('POST', headers));
        expect(response.status).toBe(403);
        expect(sessionCookieHeader(response)).toBeUndefined();
    });

    it('clears a leftover connect notice with the session', async () => {
        const response = await POST(logoutRequest('POST', { origin: ORIGIN }));
        expect(response.cookies.get('passkey_signed_out')?.value).toBe('true');
        expect(response.cookies.has('passkey_preferred')).toBe(false);
        const header = response.headers.getSetCookie().find(cookie => cookie.startsWith('connect_notice='));
        expect(header).toMatch(/^connect_notice=;/);
        expect(header).toMatch(/Max-Age=0|Expires=/i);
    });

    it('signs out a same-origin form from a no-referrer account page', async () => {
        const response = await POST(logoutRequest('POST', {
            origin: 'null',
            'sec-fetch-site': 'same-origin',
            'sec-fetch-mode': 'navigate',
            'content-type': 'application/x-www-form-urlencoded',
        }));
        expect(response.status).toBe(303);
        expect(response.headers.get('location')).toBe(`${ORIGIN}/`);
        expectSessionCleared(response);
    });

    it('signs out a same-origin web form and sends the browser home with a GET', async () => {
        const response = await POST(logoutRequest('POST', {
            origin: ORIGIN,
            'sec-fetch-site': 'same-origin',
            'content-type': 'application/x-www-form-urlencoded',
        }));
        // 303, not 307/308: the browser must follow with GET /, not re-POST to the home page.
        expect(response.status).toBe(303);
        expect(response.headers.get('location')).toBe(`${ORIGIN}/`);
        expectSessionCleared(response);
    });

    it('sends a signed-out-from-OAuth form on to its sign-in callback', async () => {
        const next = '/sign-in?callback=%2Foauth%2Fauthorize%3Fx%3D1';
        const response = await POST(logoutRequest('POST', FORM_HEADERS, new URLSearchParams({ next }).toString()));
        expect(response.status).toBe(303);
        expect(response.headers.get('location')).toBe(`${ORIGIN}${next}`);
        expectSessionCleared(response);
    });

    it('falls back to / when the form next is off-site', async () => {
        const response = await POST(logoutRequest('POST', FORM_HEADERS, new URLSearchParams({ next: '//evil.example.com' }).toString()));
        expect(response.status).toBe(303);
        expect(response.headers.get('location')).toBe(`${ORIGIN}/`);
        expectSessionCleared(response);
    });

    it('falls back to / when the form next is longer than the login callback limit', async () => {
        const next = `/sign-in?callback=${'a'.repeat(3100)}`;
        const response = await POST(logoutRequest('POST', FORM_HEADERS, new URLSearchParams({ next }).toString()));
        expect(response.headers.get('location')).toBe(`${ORIGIN}/`);
    });

    it('ignores an unparseable form body and signs out to /', async () => {
        const response = await POST(logoutRequest('POST', { ...FORM_HEADERS, 'content-type': 'application/json' }, '{not json'));
        expect(response.status).toBe(303);
        expect(response.headers.get('location')).toBe(`${ORIGIN}/`);
        expectSessionCleared(response);
    });

    it('signs out the native client, whose URLSession request carries no Origin', async () => {
        const response = await POST(logoutRequest('POST'));
        expect(response.status).toBe(303);
        expectSessionCleared(response);
    });
});

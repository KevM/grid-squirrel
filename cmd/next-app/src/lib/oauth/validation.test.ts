import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    expectedMcpResource,
    isRegisteredRedirectUri,
    isValidCodeChallenge,
    parseRequestedScopes,
    validateRedirectUri,
    verifyPkceS256,
    resolveMcpResource,
    acceptedMcpResources,
} from './validation';

describe('oauth validation', () => {
    it('verifies valid PKCE S256 verifier against challenge', () => {
        const verifier = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
        const challenge = createHash('sha256').update(verifier).digest('base64url');
        expect(isValidCodeChallenge(challenge)).toBe(true);
        expect(verifyPkceS256(verifier, challenge)).toBe(true);
        expect(verifyPkceS256(`${verifier}x`, challenge)).toBe(false);
    });

    it('rejects short or invalid PKCE verifiers', () => {
        const short = 'too-short';
        const challenge = createHash('sha256').update(short).digest('base64url');
        expect(verifyPkceS256(short, challenge)).toBe(false);
    });

    it('accepts https, loopback http, and safe custom schemes for redirect_uri', () => {
        expect(validateRedirectUri('https://claude.ai/api/mcp/auth_callback').ok).toBe(true);
        expect(validateRedirectUri('http://127.0.0.1:6274/oauth/callback').ok).toBe(true);
        expect(validateRedirectUri('http://localhost:3000/callback').ok).toBe(true);
        expect(validateRedirectUri('cursor://anysphere.cursor-mcp/oauth/callback').ok).toBe(true);
    });

    it('keeps a valid redirect_uri exactly as sent (OAuth 2.1 exact string matching)', () => {
        // URL.href would append "/" here, so a code stored with the rewritten form
        // failed the token exchange against the client's original string.
        for (const uri of ['http://localhost:8080', 'https://claude.ai', 'cursor://anysphere.cursor-mcp/oauth/callback', 'https://claude.ai/cb?x=1']) {
            expect(validateRedirectUri(uri)).toEqual({ ok: true, uri });
        }
    });

    it('lets a loopback redirect_uri use any port (RFC 8252 §7.3)', () => {
        for (const host of ['127.0.0.1', 'localhost', '[::1]']) {
            const registered = [`http://${host}/callback`];
            expect(isRegisteredRedirectUri(registered, `http://${host}/callback`)).toBe(true);
            expect(isRegisteredRedirectUri(registered, `http://${host}:54321/callback`)).toBe(true);
            expect(isRegisteredRedirectUri([`http://${host}:3000/callback`], `http://${host}:54321/callback`)).toBe(true);
        }
    });

    it('matches everything but the loopback port exactly', () => {
        const registered = ['http://127.0.0.1/callback/abc', 'https://claude.ai/cb'];
        for (const uri of [
            'http://127.0.0.1:54321/callback',
            'http://127.0.0.1:54321/callback/abc/extra',
            'http://127.0.0.1:54321/callback/abc?x=1',
            'http://localhost:54321/callback/abc',
            'http://127.0.0.1.evil.example/callback/abc',
            'http://127.0.0.1:80@evil.example/callback/abc',
            'https://127.0.0.1:54321/callback/abc',
            'https://claude.ai:8443/cb',
        ]) {
            expect(isRegisteredRedirectUri(registered, uri), uri).toBe(false);
        }
    });

    it('rejects insecure http, fragments, javascript:, and data: redirect_uris', () => {
        expect(validateRedirectUri('http://evil.example/cb').ok).toBe(false);
        expect(validateRedirectUri('https://claude.ai/cb#frag').ok).toBe(false);
        expect(validateRedirectUri('javascript:alert(1)').ok).toBe(false);
        expect(validateRedirectUri('data:text/html,hi').ok).toBe(false);
    });

    // Both domains serve the app during the move (and the old one redirects after it), so a
    // client must not register either as its destination, whichever NEXT_PUBLIC_APP_URL names.
    it.each(['https://pwusage.fm.rodeo', 'https://gridsquirrel.app'])('rejects both production origins when the app is %s', (appUrl) => {
        vi.stubEnv('NEXT_PUBLIC_APP_URL', appUrl);
        try {
            for (const uri of ['https://pwusage.fm.rodeo/oauth/cb', 'https://gridsquirrel.app/oauth/cb', 'https://GridSquirrel.app/cb', 'https://www.gridsquirrel.app/cb']) {
                expect(validateRedirectUri(uri).ok, uri).toBe(false);
            }
            expect(validateRedirectUri('https://claude.ai/api/mcp/auth_callback').ok).toBe(true);
        } finally {
            vi.unstubAllEnvs();
        }
    });

    it("rejects PWUsage's own origin and app scheme, network and opaque schemes", () => {
        vi.stubEnv('NEXT_PUBLIC_APP_URL', 'https://pwusage.fm.rodeo');
        try {
            for (const uri of [
                'pwusage://auth/callback', // the iOS app's own sign-in callback
                'https://pwusage.fm.rodeo/oauth/cb',
                'ws://evil.example/cb', 'wss://evil.example/cb', 'ftp://evil.example/cb', 'ftps://evil.example/cb',
                'mailto:attacker@evil.example', 'tel:5551234', 'sms:5551234', 'about:blank',
                'view-source:https://evil.example', 'chrome://settings', 'intent://scan#Intent;end',
            ]) {
                expect(validateRedirectUri(uri).ok, uri).toBe(false);
            }
            // Native apps in the wild use plain hierarchical schemes (RFC 8252 prefers reverse-domain but does not require it).
            expect(validateRedirectUri('cursor://anysphere.cursor-mcp/oauth/callback').ok).toBe(true);
            expect(validateRedirectUri('vscode://vscode.github-authentication/did-authenticate').ok).toBe(true);
            expect(validateRedirectUri('com.example.app:/oauth2redirect').ok).toBe(true);
        } finally {
            vi.unstubAllEnvs();
        }
    });

    it('resolves any spelling of the MCP resource to the one canonical string, and rejects others', () => {
        const origin = 'https://pwusage.fm.rodeo';
        const canonical = 'https://pwusage.fm.rodeo/api/mcp';
        for (const raw of [null, '', canonical, 'https://pwusage.fm.rodeo:443/api/mcp', 'HTTPS://PWUSAGE.fm.rodeo/api/mcp']) {
            expect(resolveMcpResource(raw, origin), String(raw)).toBe(canonical);
        }
        for (const raw of ['https://pwusage.fm.rodeo/api/mcp/', 'https://evil.example/api/mcp', 'not a url']) {
            expect(resolveMcpResource(raw, origin), raw).toBeNull();
        }
    });

    it('defaults empty scope to all v1 read scopes and rejects unknown scopes', () => {
        expect(parseRequestedScopes(null)).toEqual({ ok: true, scopes: ['billing:read', 'usage:read'] });
        expect(parseRequestedScopes('billing:read')).toEqual({ ok: true, scopes: ['billing:read'] });
        expect(parseRequestedScopes('billing:read battery:write').ok).toBe(false);
    });

    it('validates RFC 8707 resource matches canonical /api/mcp URL', () => {
        expect(expectedMcpResource('https://pwusage.fm.rodeo')).toBe('https://pwusage.fm.rodeo/api/mcp');
        expect(resolveMcpResource('https://pwusage.fm.rodeo/api/mcp', 'https://pwusage.fm.rodeo')).toBe('https://pwusage.fm.rodeo/api/mcp');
        expect(resolveMcpResource('https://other.example/api/mcp', 'https://pwusage.fm.rodeo')).toBeNull();
    });

    describe('domain move', () => {
        const NEW = 'https://beta.gridsquirrel.app';
        const LEGACY_RESOURCE = 'https://pwusagebeta.fm.rodeo/api/mcp';
        const CANONICAL_RESOURCE = 'https://beta.gridsquirrel.app/api/mcp';

        afterEach(() => {
            delete process.env.LEGACY_APP_URL;
            delete process.env.NEXT_PUBLIC_APP_URL;
        });

        it('accepts the legacy resource only while the move is on', () => {
            process.env.NEXT_PUBLIC_APP_URL = NEW;
            expect(resolveMcpResource(LEGACY_RESOURCE, NEW)).toBeNull();
            expect(acceptedMcpResources(NEW)).toEqual([CANONICAL_RESOURCE]);

            process.env.LEGACY_APP_URL = 'https://pwusagebeta.fm.rodeo';
            expect(resolveMcpResource(LEGACY_RESOURCE, NEW)).toBe(LEGACY_RESOURCE);
            expect(resolveMcpResource('HTTPS://pwusagebeta.fm.rodeo:443/api/mcp', NEW)).toBe(LEGACY_RESOURCE);
            expect(acceptedMcpResources(NEW)).toEqual([CANONICAL_RESOURCE, LEGACY_RESOURCE]);
            expect(resolveMcpResource('https://evil.example/api/mcp', NEW)).toBeNull();
        });

        it('still resolves a missing resource to the canonical one', () => {
            process.env.NEXT_PUBLIC_APP_URL = NEW;
            process.env.LEGACY_APP_URL = 'https://pwusagebeta.fm.rodeo';
            expect(resolveMcpResource(null, NEW)).toBe(CANONICAL_RESOURCE);
        });
    });
});

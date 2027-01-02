// Standalone Node 24+ test. No app bootstrap, build, package install or dotenv.
import { registerHooks } from 'node:module';
import { test } from 'node:test';

const root = new URL('../../cmd/next-app/src/lib/', import.meta.url);
const modules = new Set([
    "ios-app-version", "accounts/provider-connect", "domain-move", 'app-origin', 'safe-path', 'tesla-login-attempt', 'tesla-apps',
    'accounts/accounts-flag', 'accounts/account-email-origin', 'accounts/webauthn-config',
    'oauth/validation', 'oauth/types', 'own-hosts', 'url-utils', 'mcp/server-url',
].map(name => new URL(name + '.ts', root).href));

// Resolve only the reviewed, dependency-free subset of the production modules.
const hooks = registerHooks({
    resolve(specifier, { parentURL }) {
        if (['crypto', 'node:crypto'].includes(specifier)) {
            return { shortCircuit: true, url: 'node:crypto' };
        }
        if (specifier === './env' && parentURL === new URL('tesla-apps.ts', root).href) {
            return { shortCircuit: true, url: 'data:text/javascript,export function requireEnv(){throw Error("Unexpected configuration access")}' };
        }
        const url = new URL(specifier + '.ts', parentURL).href;
        if (!modules.has(url)) throw Error('Unexpected cutover dependency');
        return { shortCircuit: true, url, format: 'module-typescript' };
    },
});
const load = name => import(new URL(name, root).href);
const routing = await load('domain-move');
const login = await load('tesla-login-attempt');
const email = await load('accounts/account-email-origin');
const passkeys = await load('accounts/webauthn-config');
const oauth = await load('oauth/validation');
const { checkMinimumIosAppVersion } = await load("ios-app-version");
const { decideProviderConnect } = await load("accounts/provider-connect");
hooks.deregister();

function check(condition, label) {
    if (!condition) throw Error(label);
}

function request(origin, path, cookie = false) {
    return {
        method: 'GET', nextUrl: new URL(path, origin),
        headers: new Headers({ accept: 'text/html' }),
        cookies: { get: name => cookie && name === 'site_auth' ? { value: 'synthetic' } : undefined },
    };
}

for (const beta of [false, true]) {
    const old = beta ? 'https://pwusagebeta.fm.rodeo' : 'https://pwusage.fm.rodeo';
    const main = beta ? 'https://beta.gridsquirrel.app' : 'https://gridsquirrel.app';
    test(beta ? 'beta move' : 'production move and fallback', () => {
        Object.assign(process.env, {
            NODE_ENV: 'production', VERCEL_ENV: beta ? 'preview' : 'production',
            NEXT_PUBLIC_APP_URL: old, LEGACY_APP_URL: '', ACCOUNTS_SIGN_IN: 'off',
            WEBAUTHN_RP_ID: new URL(main).host, TESLA_CONSENT_APP: 'tesla:pwusage',
        });
        const decide = path => routing.legacyHostDecision(request(old, path));
        check(decide('/history').kind === 'serve', 'baseline navigation');
        check(!passkeys.passkeysAvailableForHost(new URL(main).host), 'accounts off');
        check(!oauth.resolveMcpResource(main + '/api/mcp', old), 'new resource before move');

        Object.assign(process.env, {
            NEXT_PUBLIC_APP_URL: main, LEGACY_APP_URL: old, ACCOUNTS_SIGN_IN: 'on',
            TESLA_CONSENT_APP: 'tesla:gridsquirrel',
        });
        for (const origin of [old, main]) {
            check(email.accountEmailOrigin(request(origin, '/')) === main, 'email destination');
            check(passkeys.passkeysAvailableForHost(new URL(origin).host) === (origin === main), 'RP host');
            const resource = origin + '/api/mcp';
            check(oauth.resolveMcpResource(resource, main) === resource, 'MCP continuity');
            for (const path of ['/api/health', '/api/sites', '/api/mobile/connect-ticket',
                '/api/trmnl/markup', '/api/mcp', '/.well-known/oauth-authorization-server',
                '/.well-known/apple-app-site-association', '/auth/tesla-callback', '/carry-over/issue']) {
                check(routing.legacyHostDecision(request(origin, path, true)).kind === 'serve', path);
            }
        }
        check(oauth.resolveMcpResource(null, main) === main + '/api/mcp', 'default resource');
        check(!oauth.resolveMcpResource('https://other.invalid/api/mcp', main), 'foreign resource');
        const page = '/history?year=2026';
        check(decide(page).location?.href === main + page, 'signed-out bookmark');
        const start = routing.legacyHostDecision(request(old, page, true)).location;
        check(start?.origin === main && start.pathname === '/carry-over/start'
            && start.searchParams.get('next') === page, 'cookie starts transfer only');
        check(routing.legacyHostDecision(request(main, page, true)).kind === 'serve', 'no return loop');
        for (const path of ['/login?callback=%2Fhistory', '/login?mobile_challenge=x&mobile_state=y',
            '/login?mobile_challenge=x&mobile_state=y&connect_ticket=z']) {
            check(decide(path).location?.href === main + path, 'login forwarding');
            check(!login.productionLoginRedirect(request(main, path)), 'consent convergence');
        }
        check(login.teslaLoginBaseUrl(main) === main, 'consent origin');
        if (!beta) {
            process.env.TESLA_CONSENT_APP = 'tesla:pwusage';
            check(login.productionLoginRedirect(request(main, '/login'))?.origin === old, 'legacy consent');
            check(decide('/login').kind === 'serve', 'no legacy consent loop');
        }
    });
}

test('supported legacy client and obsolete build with a fictional minimum', () => {
    check(!checkMinimumIosAppVersion(null, '2.0').required, 'unversioned web request');
    check(!checkMinimumIosAppVersion('2.0', '2.0').required, 'oldest supported build');
    check(checkMinimumIosAppVersion('1.9', '2.0').required, 'obsolete build');
});

test('email-first account reconnect and Tesla ownership decisions', () => {
    const fresh = { id: 'new', isActive: true, isEmpty: true, confirmedEmail: 'new@example.invalid' };
    const existing = { id: 'existing', isActive: true, isEmpty: false, confirmedEmail: null };
    check(decideProviderConnect(existing, existing).kind === 'same', 'reconnect');
    const fold = decideProviderConnect(fresh, existing);
    check(fold.kind === 'fold' && fold.from === fresh.id && fold.into === existing.id, 'fold direction');
    check(decideProviderConnect(fresh, { ...existing, confirmedEmail: 'other@example.invalid' })
        .reason === 'owned_by_confirmed_account', 'claimed destination');
    check(decideProviderConnect({ ...fresh, isEmpty: false }, existing)
        .reason === 'signed_in_account_not_empty', 'occupied source');
});

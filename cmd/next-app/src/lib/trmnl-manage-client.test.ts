import { describe, expect, it, vi } from 'vitest';
import {
  buildManageLoginRedirectUrl,
  createManageLaunchController,
  loadManageInitialData,
  stripManageCredentialsFromUrl,
} from './trmnl-manage-client';

describe('trmnl-manage-client', () => {
  it('strips token, jwt, and handoff from the visible URL while preserving uuid and plugin_setting_id', () => {
    const replaceState = vi.fn();
    const changed = stripManageCredentialsFromUrl(
      'https://pwusage.fm.rodeo/trmnl/manage?uuid=dev-1&token=secret-jwt-1&plugin_setting_id=42',
      replaceState
    );
    expect(changed).toBe(true);
    expect(replaceState).toHaveBeenCalledWith('/trmnl/manage?uuid=dev-1&plugin_setting_id=42');

    const replaceStateJwt = vi.fn();
    stripManageCredentialsFromUrl(
      'https://pwusage.fm.rodeo/trmnl/manage?uuid=dev-1&jwt=secret-jwt-2&handoff=abc',
      replaceStateJwt
    );
    expect(replaceStateJwt).toHaveBeenCalledWith('/trmnl/manage?uuid=dev-1');
  });

  it('calls browser fetch without binding it to the launch options', async () => {
    async function browserFetch(this: unknown, url: RequestInfo | URL) {
      // Window.fetch rejects arbitrary receivers before sending a request.
      if (this !== undefined && this !== globalThis) throw new TypeError('Illegal invocation');
      return url === '/api/sites' ? Response.json([{ id: 'home' }]) : Response.json({ site_id: 'home' });
    }

    const entry = createManageLaunchController().launch({
      uuid: 'display', pluginSettingId: null, fetchImpl: browserFetch, onRedirect: vi.fn(),
    });
    expect((await entry.promise).installData?.site_id).toBe('home');
  });

  it('redirects a signed-out installer without carrying provider credentials', async () => {
    const redirects: string[] = [];
    const result = await loadManageInitialData({
      uuid: 'device', fetchImpl: async () => new Response(null, { status: 401 }),
      onRedirect: url => redirects.push(url),
    });
    expect(result.redirecting).toBe(true);
    expect(redirects[0]).toBe(buildManageLoginRedirectUrl({ uuid: 'device' }));
  });

  it('blocks the editor for signed-in non-installers without a login loop', async () => {
    const redirect = vi.fn();
    const fetchImpl = vi.fn(async (url: RequestInfo | URL) => String(url) === '/api/sites'
      ? Response.json([{ id: 'home' }]) : new Response(null, { status: 403 }));
    vi.useFakeTimers();
    try {
      const check = expect(loadManageInitialData({
        uuid: 'device', onRedirect: redirect, fetchImpl,
      })).rejects.toMatchObject({ message: expect.stringMatching(/installer/i), sites: [{ id: 'home' }] });
      await vi.runAllTimersAsync();
      await check;
      expect(fetchImpl).toHaveBeenCalledTimes(5);
    } finally {
      vi.useRealTimers();
    }
    expect(redirect).not.toHaveBeenCalled();
  });

  it('sends someone without a connected home straight to reconnecting', async () => {
    const redirect = vi.fn();
    const fetchImpl = vi.fn(async (url: RequestInfo | URL) => String(url) === '/api/sites'
      ? Response.json([]) : new Response(null, { status: 403 }));
    const result = await loadManageInitialData({ uuid: 'device', onRedirect: redirect, fetchImpl });
    expect(result.redirecting).toBe(true);
    expect(redirect.mock.calls).toEqual([['/trmnl/recover']]);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('does not mistake a failed home list for having no home', async () => {
    const redirect = vi.fn();
    await expect(loadManageInitialData({
      uuid: 'device', onRedirect: redirect,
      fetchImpl: async url => new Response(null, { status: String(url) === '/api/sites' ? 500 : 403 }),
    })).rejects.toMatchObject({ sites: [] });
    expect(redirect).not.toHaveBeenCalled();
  });

  it('stops retrying when the installer leaves Configure during the delay', async () => {
    const controller = createManageLaunchController();
    const fetchImpl = vi.fn(async (url: RequestInfo | URL) => String(url) === '/api/sites'
      ? Response.json([{ id: 'home' }]) : new Response(null, { status: 403 }));
    vi.useFakeTimers();
    try {
      const entry = controller.launch({ uuid: 'device', pluginSettingId: null, fetchImpl, onRedirect: vi.fn() });
      await vi.advanceTimersByTimeAsync(500);
      controller.setActive(false);
      await vi.runAllTimersAsync();
      expect((await entry.promise).installData).toBeNull();
      expect(fetchImpl).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('prevents a stale pending request from redirecting after navigating away', async () => {
    const controller = createManageLaunchController();
    const redirects: string[] = [];
    let resolveSites!: (res: Response) => void;
    const sitesPromise = new Promise<Response>((resolve) => {
      resolveSites = resolve;
    });

    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === '/api/sites') return sitesPromise;
      if (url.startsWith('/api/trmnl/manage?')) {
        return Promise.resolve(new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401 }));
      }
      return Promise.resolve(new Response('{}', { status: 200 }));
    }) as unknown as typeof fetch;

    const entry = controller.launch({
      uuid: 'dev-1',
      pluginSettingId: null,
      fetchImpl: fetchMock,
      onRedirect: (u) => redirects.push(u),
    });

    // User navigates away before /api/sites resolves
    controller.setActive(false);
    resolveSites(new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401 }));
    await entry.promise;

    expect(redirects).toEqual([]);
  });

  it('deduplicates launches and only requests sites and installation', async () => {
    const controller = createManageLaunchController();
    const fetchImpl = vi.fn(async (url: RequestInfo | URL) =>
      String(url) === '/api/sites' ? Response.json([]) : Response.json({ site_id: 'home' }));
    const request = { uuid: 'device', pluginSettingId: null, fetchImpl, onRedirect: vi.fn() };
    const first = controller.launch(request);
    expect(controller.launch(request) === first).toBe(true);
    expect((await first.promise).installData?.site_id).toBe('home');
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
});

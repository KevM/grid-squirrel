import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { getUserMock, redirectMock, headersMock } = vi.hoisted(() => ({
  getUserMock: vi.fn(),
  redirectMock: vi.fn((url: string) => { throw new Error(`REDIRECT:${url}`); }),
  headersMock: vi.fn(),
}));

vi.mock('@/lib/auth-checks', () => ({ getCurrentUser: getUserMock }));
vi.mock('next/navigation', () => ({ redirect: redirectMock }));
vi.mock('next/headers', () => ({ headers: headersMock }));

import { renderToStaticMarkup } from 'react-dom/server';
import { TRANSITION_COPY } from '@/lib/brand';
import ContinuePage from './page';

const props = (to?: string) => ({ searchParams: Promise.resolve({ to }) }) as never;

describe('ContinuePage', () => {
  beforeEach(() => {
    getUserMock.mockReset();
    headersMock.mockReset();
    redirectMock.mockClear();
    headersMock.mockResolvedValue({ get: () => 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) Safari/604.1' });
  });
  afterEach(() => vi.unstubAllEnvs());

  it('signs in with Tesla while the accounts switch is off', async () => {
    getUserMock.mockResolvedValue(null);
    const html = renderToStaticMarkup(await ContinuePage(props('/account')));
    expect(html).toContain('href="/login?callback=%2Faccount"');
  });

  it('signs in by email once the accounts switch is on, without the Tesla consent note', async () => {
    vi.stubEnv('ACCOUNTS_SIGN_IN', 'on');
    getUserMock.mockResolvedValue(null);
    const html = renderToStaticMarkup(await ContinuePage(props('/account')));
    expect(html).toContain('href="/sign-in?callback=%2Faccount"');
    expect(html).not.toContain(TRANSITION_COPY.signInNote);
  });

  it('forwards a signed-in visitor to the validated target', async () => {
    getUserMock.mockResolvedValue({ id: 'u1' });
    await expect(ContinuePage(props('/site/1/live?action=park'))).rejects.toThrow('REDIRECT:/site/1/live?action=park');
  });

  it('forwards to / when the target is an open-redirect attempt', async () => {
    getUserMock.mockResolvedValue({ id: 'u1' });
    await expect(ContinuePage(props('//evil.com'))).rejects.toThrow('REDIRECT:/');
  });

  it('renders the gate (no redirect) for an unauthenticated visitor', async () => {
    getUserMock.mockResolvedValue(null);
    const el = await ContinuePage(props('/site/1/live?action=park'));
    expect(el).toBeTruthy();
    expect(redirectMock).not.toHaveBeenCalled();
  });

  it('shows the Tesla consent note linked to the sign-in action', async () => {
    getUserMock.mockResolvedValue(null);
    const html = renderToStaticMarkup(await ContinuePage(props('/site/1')));
    expect(html).toContain(TRANSITION_COPY.signInNote);
    expect(html).toContain('aria-describedby="tesla-consent-note"');
  });

  it('shows iPhone visitors the Camera app steps with the current app icon', async () => {
    getUserMock.mockResolvedValue(null);
    const html = renderToStaticMarkup(await ContinuePage(props('/trmnl/recover')));
    for (const caption of ['Swipe up to go home', 'Open the Camera app', 'Point it at the QR code']) {
      expect(html).toContain(caption);
    }
    // Safari drops list semantics from `list-none` lists unless the role is explicit.
    expect(html).toMatch(/<ol role="list"/);
    expect(html).toContain('/brand/icon-light.png');
    expect(html).toContain('/brand/icon-dark.png');
    expect(html).not.toContain('camera-scan-steps');
  });

  it('leaves the iPhone steps out on other devices', async () => {
    headersMock.mockResolvedValue({ get: () => 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/140.0' });
    getUserMock.mockResolvedValue(null);
    const html = renderToStaticMarkup(await ContinuePage(props('/trmnl/recover')));
    expect(html).not.toContain('Open the Camera app');
  });
});

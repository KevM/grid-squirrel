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
});

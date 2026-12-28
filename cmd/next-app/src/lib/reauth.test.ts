import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  cookies: vi.fn(),
  getCurrentUser: vi.fn(),
  getAuthorizedSites: vi.fn(),
  homeReadMode: vi.fn(),
  getTeslaConnectionState: vi.fn(),
  getGateState: vi.fn(),
  accountsSignInEnabled: vi.fn(),
  logEvent: vi.fn(),
}));
vi.mock('@/lib/observability', () => ({ logEvent: mocks.logEvent }));

vi.mock('next/headers', () => ({ cookies: mocks.cookies }));
vi.mock('@/lib/auth-checks', () => ({ getCurrentUser: mocks.getCurrentUser, getAuthorizedSites: mocks.getAuthorizedSites }));
vi.mock('./home-membership-access', () => ({ homeReadMode: mocks.homeReadMode }));
vi.mock('@/lib/accounts/accounts-flag', () => ({ accountsSignInEnabled: mocks.accountsSignInEnabled }));
vi.mock('@/lib/user-repo', () => ({
  UserRepo: class {
    getTeslaConnectionState = mocks.getTeslaConnectionState;
    getGateState = mocks.getGateState;
  },
}));

import { resolveReauthReason } from './reauth';

describe('resolveReauthReason', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.homeReadMode.mockReturnValue(null);
    mocks.getAuthorizedSites.mockResolvedValue([]);
    mocks.cookies.mockResolvedValue({ get: vi.fn(() => ({ value: 'session' })) });
    mocks.getCurrentUser.mockResolvedValue({ id: 'user-1' });
    mocks.getTeslaConnectionState.mockResolvedValue({ is_active: true, auth_status: 'active', tesla_refresh_state: 'ready', has_refresh_token: true });
    mocks.accountsSignInEnabled.mockReturnValue(false);
    mocks.getGateState.mockResolvedValue({
      is_active: true, auth_status: 'active', tesla_refresh_state: 'ready', has_refresh_token: true,
      email_verified: true, has_tesla_subject: true,
    });
  });

  it('returns signed-out when there is no site_auth cookie', async () => {
    mocks.cookies.mockResolvedValue({ get: vi.fn(() => undefined) });
    await expect(resolveReauthReason()).resolves.toBe('signed-out');
    expect(mocks.getCurrentUser).not.toHaveBeenCalled();
  });

  it('returns session-expired when the cookie fails DB validation', async () => {
    mocks.getCurrentUser.mockResolvedValue(null);
    await expect(resolveReauthReason()).resolves.toBe('session-expired');
  });

  it('returns tesla-reconnect when the user has no refresh token', async () => {
    mocks.getTeslaConnectionState.mockResolvedValue({ tesla_refresh_state: 'ready', has_refresh_token: false });
    await expect(resolveReauthReason()).resolves.toBe('tesla-reconnect');
  });

  it('returns tesla-reconnect when tesla_refresh_state is reconnect_required', async () => {
    mocks.getTeslaConnectionState.mockResolvedValue({ has_refresh_token: true, tesla_refresh_state: 'reconnect_required' });
    await expect(resolveReauthReason()).resolves.toBe('tesla-reconnect');
  });

  it('returns null for a valid session with a usable connection', async () => {
    await expect(resolveReauthReason()).resolves.toBeNull();
  });

  it('skips the Tesla check when requireTesla is false', async () => {
    await expect(resolveReauthReason({ requireTesla: false })).resolves.toBeNull();
    expect(mocks.getTeslaConnectionState).not.toHaveBeenCalled();
  });

  it('switch off: an unconfirmed account with a working connection resolves null', async () => {
    mocks.getGateState.mockResolvedValue({
      is_active: true, auth_status: 'active', tesla_refresh_state: 'ready', has_refresh_token: true,
      email_verified: false, has_tesla_subject: false,
    });
    await expect(resolveReauthReason()).resolves.toBeNull();
    expect(mocks.getGateState).not.toHaveBeenCalled();
  });

  describe('with ACCOUNTS_SIGN_IN on', () => {
    beforeEach(() => {
      mocks.accountsSignInEnabled.mockReturnValue(true);
    });

    it.each(['compat', 'home'])('allows saved access in %s only for readable Homes', async mode => {
      mocks.homeReadMode.mockReturnValue(mode);
      mocks.getGateState.mockResolvedValue({ email_verified: true, has_tesla_subject: true, has_refresh_token: false });
      mocks.getAuthorizedSites.mockResolvedValue([{ id: 'home' }]);
      await expect(resolveReauthReason({ allowHomeRead: true })).resolves.toBeNull();
      expect(mocks.getAuthorizedSites).toHaveBeenCalledWith('read');
      await expect(resolveReauthReason()).resolves.toBe('tesla-reconnect');
      mocks.getAuthorizedSites.mockResolvedValue([]);
      await expect(resolveReauthReason({ allowHomeRead: true })).resolves.toBe('tesla-reconnect');
    });

    it('requires confirmed email before looking up disconnected Home access', async () => {
      mocks.homeReadMode.mockReturnValue('home');
      mocks.getGateState.mockResolvedValue({ email_verified: false, has_refresh_token: false });
      await expect(resolveReauthReason({ allowHomeRead: true })).resolves.toBe('email-unconfirmed');
      expect(mocks.getAuthorizedSites).not.toHaveBeenCalled();
    });

    it("resolves 'email-unconfirmed' before any Tesla check when no email is confirmed", async () => {
      mocks.getGateState.mockResolvedValue({
        is_active: true, auth_status: 'active', tesla_refresh_state: 'ready', has_refresh_token: false,
        email_verified: false, has_tesla_subject: false,
      });
      await expect(resolveReauthReason()).resolves.toBe('email-unconfirmed');
      expect(mocks.getTeslaConnectionState).not.toHaveBeenCalled();
    });

    it('skips the email check when requireEmail is false', async () => {
      mocks.getGateState.mockResolvedValue({
        is_active: true, auth_status: 'active', tesla_refresh_state: 'ready', has_refresh_token: true,
        email_verified: false, has_tesla_subject: true,
      });
      await expect(resolveReauthReason({ requireEmail: false })).resolves.toBeNull();
    });

    it("resolves 'tesla-connect' when there is no tesla_subject and no refresh token", async () => {
      mocks.getGateState.mockResolvedValue({
        is_active: true, auth_status: 'active', tesla_refresh_state: 'ready', has_refresh_token: false,
        email_verified: true, has_tesla_subject: false,
      });
      await expect(resolveReauthReason()).resolves.toBe('tesla-connect');
    });

    it("resolves 'tesla-reconnect' when tesla_subject is set but there is no refresh token", async () => {
      mocks.getGateState.mockResolvedValue({
        is_active: true, auth_status: 'active', tesla_refresh_state: 'ready', has_refresh_token: false,
        email_verified: true, has_tesla_subject: true,
      });
      await expect(resolveReauthReason()).resolves.toBe('tesla-reconnect');
    });

    it('resolves null with a confirmed email when requireTesla is false', async () => {
      mocks.getGateState.mockResolvedValue({
        is_active: true, auth_status: 'active', tesla_refresh_state: 'ready', has_refresh_token: false,
        email_verified: true, has_tesla_subject: false,
      });
      await expect(resolveReauthReason({ requireTesla: false })).resolves.toBeNull();
    });
  });

  it('logs auth.gate.shown with only the reason when the switch is on', async () => {
    mocks.accountsSignInEnabled.mockReturnValue(true);
    mocks.getGateState.mockResolvedValue({
      is_active: true, auth_status: 'active', tesla_refresh_state: 'ready', has_refresh_token: false,
      email_verified: true, has_tesla_subject: false,
    });
    await resolveReauthReason();
    expect(mocks.logEvent).toHaveBeenCalledWith('info', 'auth.gate.shown', { reason: 'tesla-connect' });
  });

  it('does not log when log is false', async () => {
    mocks.accountsSignInEnabled.mockReturnValue(true);
    mocks.getGateState.mockResolvedValue({
      is_active: true, auth_status: 'active', tesla_refresh_state: 'ready', has_refresh_token: false,
      email_verified: true, has_tesla_subject: false,
    });
    await expect(resolveReauthReason({ log: false })).resolves.toBe('tesla-connect');
    expect(mocks.logEvent).not.toHaveBeenCalled();
  });

  it('never logs signed-out', async () => {
    mocks.accountsSignInEnabled.mockReturnValue(true);
    mocks.cookies.mockResolvedValue({ get: () => undefined });
    await expect(resolveReauthReason()).resolves.toBe('signed-out');
    expect(mocks.logEvent).not.toHaveBeenCalled();
  });

  it('does not log auth.gate.shown when the switch is off', async () => {
    mocks.getTeslaConnectionState.mockResolvedValue({ has_refresh_token: false });
    await expect(resolveReauthReason()).resolves.toBe('tesla-reconnect');
    expect(mocks.logEvent).not.toHaveBeenCalled();
  });
});

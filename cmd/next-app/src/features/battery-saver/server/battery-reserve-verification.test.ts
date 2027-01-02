import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as holdStore from './battery-hold-repo';
import type { ReserveCheck } from './battery-hold-repo';
import { TeslaAuthError } from '@/lib/tesla-fleet-errors';
import { TeslaRefreshBackoffError } from '@/lib/tesla-refresh-outcome';

const mocks = vi.hoisted(() => ({
  createSiteTeslaClient: vi.fn(),
  createTeslaClientForSiteMember: vi.fn(),
  siteMembershipEnabled: vi.fn(),
}));

vi.mock('@/lib/tesla-client-factory', () => ({
  createTeslaClientForSite: mocks.createSiteTeslaClient,
  createTeslaClientForSiteMember: mocks.createTeslaClientForSiteMember,
}));

vi.mock('@/lib/site-membership-flag', () => ({
  siteMembershipEnabled: mocks.siteMembershipEnabled,
}));

import { verifyBatteryReserves } from './battery-reserve-verification';

function makeCheck(overrides: Partial<ReserveCheck> = {}): ReserveCheck {
  return {
    id: '42',
    site_id: 'site-1',
    status: 'restored',
    expected: 20,
    owner: '00000000-0000-0000-0000-000000000001',
    attempt: 1,
    ...overrides,
  };
}

describe('verifyBatteryReserves shared-home failover', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.siteMembershipEnabled.mockReturnValue(true);
  });

  it.each([
    [20, 'confirmed'], [0, 'mismatch'], [100, 'mismatch'], [101, 'invalid'],
    [-1, 'invalid'], [20.5, 'invalid'], [null, 'invalid'], ['20', 'invalid'],
    [new Error('read timed out'), 'unavailable'],
  ])('does not try another member for a primary reading of %s', async (reading, result) => {
    const check = makeCheck();
    const repo = {
      claimReserveChecks: vi.fn().mockResolvedValue([check]),
      getRestoreCandidates: vi.fn(),
      finishReserveCheck: vi.fn().mockResolvedValue(true),
    };
    mocks.createSiteTeslaClient.mockResolvedValue({
      getEnergySiteInfo: async () => {
        if (reading instanceof Error) throw reading;
        return { backup_reserve_percent: reading };
      },
    });
    await verifyBatteryReserves(repo as unknown as typeof holdStore);
    expect(repo.finishReserveCheck).toHaveBeenCalledWith(check, result);
    expect(repo.getRestoreCandidates).not.toHaveBeenCalled();
    expect(mocks.createTeslaClientForSiteMember).not.toHaveBeenCalled();
  });

  it('verifies a restored reserve through the recovery member during rollback', async () => {
    mocks.siteMembershipEnabled.mockReturnValue(false);
    const check = makeCheck();
    const repo = {
      claimReserveChecks: vi.fn().mockResolvedValue([check]),
      getRestoreCandidates: vi.fn().mockResolvedValue(['fallback']),
      finishReserveCheck: vi.fn().mockResolvedValue(true),
    };
    mocks.createSiteTeslaClient.mockResolvedValue(null);
    mocks.createTeslaClientForSiteMember.mockResolvedValueOnce({
      getEnergySiteInfo: async () => ({ backup_reserve_percent: 20 }),
    });
    await verifyBatteryReserves(repo as unknown as typeof holdStore);
    expect(repo.finishReserveCheck.mock.calls[0][1]).toBe('confirmed');
  });

  it('fails over to another site member when the connection client returns 403', async () => {
    const check = makeCheck();
    const repo = {
      claimReserveChecks: vi.fn().mockResolvedValue([check]),
      getRestoreCandidates: vi.fn().mockResolvedValue(['member-a', 'member-b']),
      finishReserveCheck: vi.fn().mockResolvedValue(true),
    };
    mocks.createSiteTeslaClient.mockResolvedValue({
      getEnergySiteInfo: vi.fn().mockRejectedValue(new TeslaAuthError('Forbidden', 403)),
    });
    mocks.createTeslaClientForSiteMember
      .mockRejectedValueOnce(new TeslaRefreshBackoffError(60))
      .mockResolvedValueOnce({
        getEnergySiteInfo: vi.fn().mockResolvedValue({ backup_reserve_percent: 20 }),
      });

    await verifyBatteryReserves(repo as unknown as typeof holdStore);

    expect(repo.getRestoreCandidates).toHaveBeenCalledWith(42);
    expect(mocks.createTeslaClientForSiteMember).toHaveBeenCalledWith('site-1', 'member-a');
    expect(mocks.createTeslaClientForSiteMember).toHaveBeenCalledWith('site-1', 'member-b');
    expect(repo.finishReserveCheck).toHaveBeenCalledWith(check, 'confirmed');
  });

  it('records unavailable when all members fail with not-applied errors', async () => {
    const check = makeCheck();
    const repo = {
      claimReserveChecks: vi.fn().mockResolvedValue([check]),
      getRestoreCandidates: vi.fn().mockResolvedValue(['member-a']),
      finishReserveCheck: vi.fn().mockResolvedValue(true),
    };
    mocks.createSiteTeslaClient.mockResolvedValue({
      getEnergySiteInfo: vi.fn().mockRejectedValue(new TeslaAuthError('Forbidden', 403)),
    });
    mocks.createTeslaClientForSiteMember.mockResolvedValue({
      getEnergySiteInfo: vi.fn().mockRejectedValue(new TeslaAuthError('Unauthorized', 401)),
    });

    await verifyBatteryReserves(repo as unknown as typeof holdStore);

    expect(repo.finishReserveCheck).toHaveBeenCalledWith(check, 'unavailable');
  });
});

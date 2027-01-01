import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { BatteryHoldRepo, ReserveCheck } from './battery-hold-repo';
import { TeslaAuthError } from '@/lib/tesla-client';
import { TeslaRefreshBackoffError } from '@/lib/tesla-refresh-outcome';

const mocks = vi.hoisted(() => ({
  createSiteTeslaClient: vi.fn(),
  createTeslaClientForSiteMember: vi.fn(),
  siteMembershipEnabled: vi.fn(),
}));

vi.mock('./battery-hold-service', async importOriginal => {
  const actual = await importOriginal<typeof import('./battery-hold-service')>();
  return {
    ...actual,
    createSiteTeslaClient: mocks.createSiteTeslaClient,
  };
});

vi.mock('@/lib/tesla-client-factory', () => ({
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
    await verifyBatteryReserves(repo as unknown as BatteryHoldRepo);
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

    await verifyBatteryReserves(repo as unknown as BatteryHoldRepo);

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

    await verifyBatteryReserves(repo as unknown as BatteryHoldRepo);

    expect(repo.finishReserveCheck).toHaveBeenCalledWith(check, 'unavailable');
  });
});

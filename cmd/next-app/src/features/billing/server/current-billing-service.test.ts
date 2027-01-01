import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readCurrentBilling, readCurrentBillingWithSetup } from './current-billing-service';

const { readUsage, projection } = vi.hoisted(() => ({ readUsage: vi.fn(), projection: vi.fn() }));
vi.mock('@/lib/site-repo', () => ({
    SiteRepo: class {
        async getSite() { return { id: 'home', timezone: 'UTC', billing_start_day: 1 }; }
        async getSiteCurrencyCode() { return 'USD'; }
    },
}));
vi.mock('@/lib/energy-repo-factory', () => ({
    createEnergyRepo: () => ({
        getUsageByTOU: readUsage,
        getLatestTimestamp: async () => new Date('2027-01-30T10:00:00Z'),
    }),
}));
vi.mock('@/lib/projection-schedule', () => ({ readProjectionSchedule: projection }));
vi.mock('@/features/rate-plans/server/tariff-reattribution', () => ({ getSiteReattributionStatus: async () => null }));

describe('current bill usage for EV planning', () => {
    const cycleUsage = {
        siteId: 'home', timezone: 'UTC', start: new Date('2027-01-01'), end: new Date('2027-02-01'),
        observedThrough: '2027-01-30T09:55:00Z', usage: [{
            start: new Date('2027-01-01'), cost: 12, gridUsage: 1500, homeUsage: 1500,
            solarProduction: 0, batteryChange: 0,
            tariff: { id: 1, site_id: 'home', name: 'Plan', updated: new Date('2027-01-01') },
        }],
    };
    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2027-01-30T10:00:00Z'));
        readUsage.mockReset().mockResolvedValue([]);
        projection.mockReset().mockResolvedValue({ schedule: { getTariffPeriod: () => null } });
    });
    afterEach(() => { vi.useRealTimers(); });

    it('starts planning usage before the forward tariff schedule resolves', async () => {
        let release!: () => void;
        const waiting = new Promise<void>(resolve => { release = resolve; });
        projection.mockImplementationOnce(async () => {
            await waiting;
            return { schedule: { getTariffPeriod: () => null } };
        });
        const result = readCurrentBilling('home', { loadTimingHorizonDays: 11 });
        try {
            await vi.waitFor(() => expect(readUsage).toHaveBeenCalledTimes(1));
        } finally {
            release();
            await result;
        }
        expect(readUsage).toHaveBeenCalledTimes(1);
    });

    it('returns setup alongside the bill without adding it to the public summary', async () => {
        const result = await readCurrentBillingWithSetup('home', { cycleUsage });
        expect(result).toMatchObject({ status: 'current', setup: { hasTariff: false, billingDayConfirmed: false } });
        if (result.status === 'current') expect(result.summary).not.toHaveProperty('setup');
    });

    it('shares the snapshot, caps the watermark and keeps the EV horizon beyond month end', async () => {
        const result = await readCurrentBilling('home', { cycleUsage, loadTimingHorizonDays: 11 });
        expect(readUsage).not.toHaveBeenCalled();
        expect(result).toMatchObject({
            status: 'current', energyDataThrough: new Date('2027-01-30T09:50:00Z'),
            summary: { currentBill: { estimatedCost: 12 } },
        });
        expect(projection.mock.calls[0][2]).toEqual(new Date('2027-02-10T10:00:00Z'));
    });

    it.each([{ siteId: 'other' }, { timezone: 'Europe/Paris' }, { start: new Date('2027-01-02') },
        { end: new Date('2027-02-02') }])('reads usage on a snapshot mismatch %o', async mismatch => {
        await readCurrentBilling('home', { cycleUsage: { ...cycleUsage, ...mismatch } });
        expect(readUsage).toHaveBeenCalledExactlyOnceWith('home', cycleUsage.start, cycleUsage.end);
    });
    it('reads usage again when a caller requests a freshness check', async () => {
        await readCurrentBilling('home', { cycleUsage, refreshStale: true });
        expect(readUsage).toHaveBeenCalledTimes(1);
    });
});

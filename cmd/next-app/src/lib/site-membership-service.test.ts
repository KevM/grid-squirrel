import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SiteMembershipService } from './site-membership-service';
import type { FleetProduct } from './tesla-fleet-contract';
import type { TeslaClient } from './tesla-client';
import type { SiteMembershipJoinRepo } from './site-membership-join-repo';
import type { SiteRepo } from './site-repo';
import type { Importer } from './importer';

const product = (id: number) => ({ energy_site_id: id, resource_type: 'battery' }) as FleetProduct;

describe('SiteMembershipService login reconciliation', () => {
    const client = { getEnergySiteInfo: vi.fn() };
    const importer = { ensureSite: vi.fn() };
    const members = { isPendingErasureId: vi.fn(), membersForUser: vi.fn(), membersForHardware: vi.fn(), commitDecision: vi.fn(), markChecked: vi.fn() };
    const sites = { suspendMember: vi.fn(), removePausedPlaceholder: vi.fn(), touchMember: vi.fn(), needsInitialImport: vi.fn(), removeMemberIfMissing: vi.fn(), repairConnection: vi.fn() };
    const clientForUser = vi.fn();
    const fetchedAt = new Date('2026-11-09T12:00:00Z');
    const service = () => new SiteMembershipService(client as unknown as TeslaClient,
        importer as unknown as Importer, members as unknown as SiteMembershipJoinRepo,
        sites as unknown as SiteRepo, clientForUser);

    beforeEach(() => {
        vi.resetAllMocks();
        client.getEnergySiteInfo.mockResolvedValue({ id: 'hardware-1', site_name: 'Home' });
        members.membersForUser.mockResolvedValue([]);
        members.membersForHardware.mockResolvedValue([]);
        sites.touchMember.mockResolvedValue(true);
        sites.needsInitialImport.mockResolvedValue(false);
        sites.removeMemberIfMissing.mockResolvedValue(true);
    });

    it('imports a fresh setup and retries an incomplete import using the current Tesla alias', async () => {
        members.commitDecision.mockResolvedValue({ kind: 'fresh', siteId: 'setup-new' });
        expect(await service().syncLogin('user', [product(10)], fetchedAt)).toEqual(['setup-new']);
        members.membersForUser.mockResolvedValue([{ site_id: 'setup-new', tesla_energy_site_id: '10' }]);
        sites.needsInitialImport.mockResolvedValue(true);
        await service().syncLogin('user', [product(10)], fetchedAt);
        expect(importer.ensureSite).toHaveBeenCalledTimes(2);
        expect(importer.ensureSite).toHaveBeenNthCalledWith(1, 'setup-new', undefined, '10');
        expect(importer.ensureSite).toHaveBeenNthCalledWith(2, 'setup-new', undefined, '10');
    });

    it('cleans up a paused fresh placeholder by internal ID and Tesla alias', async () => {
        members.commitDecision.mockResolvedValue({ kind: 'fresh', siteId: 'setup-new' });
        importer.ensureSite.mockRejectedValue({ code: 'GS001' });
        expect(await service().syncLogin('user', [product(10)], fetchedAt)).toEqual([]);
        expect(sites.removePausedPlaceholder).toHaveBeenCalledWith('setup-new', 'user', fetchedAt, '10');
    });

    it('skips a blocked join and still returns a mapped sibling', async () => {
        members.commitDecision.mockResolvedValueOnce({ kind: 'blocked' }).mockResolvedValueOnce({ kind: 'mapped', siteId: 'mine' });
        expect(await service().syncLogin('user', [product(1), product(2)], fetchedAt)).toEqual(['mine']);
        expect(importer.ensureSite).not.toHaveBeenCalled();
        expect(sites.repairConnection).toHaveBeenCalledExactlyOnceWith('mine');
    });

    it('keeps the original membership suspended on repeated incomplete replacement lists', async () => {
        members.membersForUser.mockResolvedValue([
            { site_id: 'old', tesla_energy_site_id: '10', suspended: true },
            { site_id: 'new', tesla_energy_site_id: '20', missing_hardware: true },
        ]);
        client.getEnergySiteInfo.mockResolvedValue({});
        await service().syncLogin('user', [product(20)], fetchedAt);
        expect(sites.suspendMember).toHaveBeenCalledTimes(1);
        expect(sites.removeMemberIfMissing).not.toHaveBeenCalled();
    });

    it('recognizes a paused product before querying another member’s unavailable account', async () => {
        members.membersForUser.mockResolvedValue([{ site_id: 'healthy', tesla_energy_site_id: '20' }]);
        members.isPendingErasureId.mockResolvedValue(true);
        members.membersForHardware.mockResolvedValue([{ user_id: 'other', is_active: true, refresh_token: 'fixture' }]);
        clientForUser.mockRejectedValue(new Error('unavailable'));
        const paused = vi.fn();
        expect(await service().syncLogin('user', [product(10), product(20)], fetchedAt, paused)).toEqual(['healthy']);
        expect(members.membersForHardware).not.toHaveBeenCalled();
        expect(paused).toHaveBeenCalledTimes(1);
    });

    it('skips only a home awaiting archive erasure and reports the pause', async () => {
        members.commitDecision.mockRejectedValueOnce({ code: 'GS001' }).mockResolvedValueOnce({ kind: 'fresh', siteId: '20' });
        const paused = vi.fn();
        const ids = await service().syncLogin('user', [product(10), product(20)], fetchedAt, paused);
        expect(ids).toEqual(['20']);
        expect(paused).toHaveBeenCalledTimes(1);
        expect(importer.ensureSite).toHaveBeenCalledExactlyOnceWith('20');
    });

    it.each([true, false])('isolates a pause first discovered on import (already mapped: %s)', async mapped => {
        const healthy = { site_id: 'home', tesla_energy_site_id: '20' };
        members.membersForUser.mockResolvedValue(mapped ? [healthy, { site_id: '10', tesla_energy_site_id: '10' }] : [healthy]);
        client.getEnergySiteInfo.mockResolvedValue({ site_name: 'Home' });
        members.commitDecision.mockResolvedValue({ kind: 'fresh', siteId: '10' });
        sites.needsInitialImport.mockResolvedValue(true);
        importer.ensureSite.mockRejectedValue({ code: 'GS001' });
        const paused = vi.fn();
        const ids = await service().syncLogin('user', [product(10), product(20)], fetchedAt, paused);
        expect(ids).toEqual(['home']);
        expect(paused).toHaveBeenCalledTimes(1);
        expect(sites.removePausedPlaceholder).toHaveBeenCalledExactlyOnceWith('10', 'user', fetchedAt);
        expect(sites.repairConnection).toHaveBeenCalledExactlyOnceWith('home');
    });

    it('touches a listed mapping without a site-info call', async () => {
        members.membersForUser.mockResolvedValue([{ site_id: 'home', tesla_energy_site_id: '10' }]);
        expect(await service().syncLogin('user', [product(10)], fetchedAt)).toEqual(['home']);
        expect(sites.touchMember).toHaveBeenCalledWith('home', 'user', '10', fetchedAt);
        expect(client.getEnergySiteInfo).not.toHaveBeenCalled();
        expect(importer.ensureSite).not.toHaveBeenCalled();
    });

    it('retries an unfinished fresh-site import on the next login', async () => {
        members.membersForUser.mockResolvedValue([{ site_id: '10', tesla_energy_site_id: '10' }]);
        sites.needsInitialImport.mockResolvedValue(true);
        await service().syncLogin('user', [product(10)], fetchedAt);
        expect(importer.ensureSite).toHaveBeenCalledWith('10');
    });

    it('immediately removes an observed member whose live product list omits their mapped site', async () => {
        const departed = { site_id: 'old-home', user_id: 'seller', tesla_energy_site_id: '10',
            is_active: true, refresh_token: 'r', auth_status: 'active', tesla_refresh_state: 'ready' };
        members.membersForHardware.mockResolvedValueOnce([departed]).mockResolvedValueOnce([]);
        members.commitDecision.mockResolvedValue({ kind: 'fresh', siteId: '20' });
        clientForUser.mockResolvedValue({ getProducts: async () => [] });

        expect(await service().syncLogin('buyer', [product(20)], fetchedAt)).toEqual(['20']);
        expect(sites.removeMemberIfMissing).toHaveBeenCalledWith('old-home', 'seller', '10', expect.any(Date));
        expect(members.commitDecision).toHaveBeenCalledWith(expect.objectContaining({
            verifiedSiteId: null, observedMembers: [], teslaId: '20', hardwareId: 'hardware-1',
        }));
        expect(importer.ensureSite).toHaveBeenCalledWith('20');
    });

    it('keeps a held mapping when a third login verifies the same member under another known ID', async () => {
        const owner = { user_id: 'owner', is_active: true, refresh_token: 'fixture' };
        const mappings = [
            { ...owner, site_id: 'held', tesla_energy_site_id: '10' },
            { ...owner, site_id: 'replacement', tesla_energy_site_id: '25' },
        ];
        members.membersForHardware.mockResolvedValue(mappings);
        members.membersForUser.mockImplementation(async id => id === 'owner' ? mappings : []);
        clientForUser.mockResolvedValue({ getProducts: async () => [product(25)] });
        members.commitDecision.mockResolvedValue({ kind: 'joined', siteId: 'replacement' });
        await service().syncLogin('third', [product(30)], fetchedAt);
        expect(sites.removeMemberIfMissing.mock.calls.length).toBe(0);
    });

    it.each(['paused failure', 'paused success', 'unrelated failure'])(
        'checks replacement IDs after a separate product lookup (%s)', async scenario => {
            const reinvited = { site_id: 'old-home', user_id: 'owner', tesla_energy_site_id: '10',
                is_active: true, refresh_token: 'r', auth_status: 'active', tesla_refresh_state: 'ready' };
            members.membersForUser.mockImplementation(async (id: string) =>
                id === 'owner' ? [{ site_id: 'old-home', tesla_energy_site_id: '10' }] : []);
            members.membersForHardware.mockResolvedValue([reinvited]);
            members.commitDecision.mockResolvedValue({ kind: 'fresh', siteId: '20' });
            members.isPendingErasureId.mockImplementation(async id => id === '25' && scenario !== 'unrelated failure');
            const ownerClient = { getProducts: async () => [product(25), product(30)],
                getEnergySiteInfo: vi.fn(async (id: string) => {
                    if (id === '25' && scenario !== 'paused success') throw new Error('lookup unavailable');
                    return { id: id === '25' ? 'paused-hardware' : 'hardware-1' };
                }) };
            clientForUser.mockResolvedValue(ownerClient);

            const login = service().syncLogin('buyer', [product(20)], fetchedAt);
            if (scenario === 'unrelated failure') {
                await expect(login).rejects.toThrow('lookup unavailable');
                expect(sites.suspendMember).toHaveBeenCalledWith('old-home', 'owner', '10', expect.any(Date));
                return;
            }
            expect(await login).toEqual(['20']);
            if (scenario === 'paused success') {
                expect(members.isPendingErasureId).toHaveBeenCalledWith('25', 'paused-hardware');
            }
            expect(ownerClient.getEnergySiteInfo).toHaveBeenCalledWith('30');
            expect(sites.removeMemberIfMissing).not.toHaveBeenCalledWith('old-home', 'owner', '10', expect.anything());
        });

    it.each([true, false])('keeps an unidentified replacement suspended (already mapped %s)', async mapped => {
        members.membersForUser.mockImplementation(async (id: string) => id === 'owner' && mapped
            ? [{ site_id: 'replacement', tesla_energy_site_id: '25', missing_hardware: true }] : []);
        members.membersForHardware.mockResolvedValue([{ site_id: 'home', user_id: 'owner',
            tesla_energy_site_id: '10', is_active: true, refresh_token: 'fixture' }]);
        members.isPendingErasureId.mockImplementation(async id => id === '25');
        members.commitDecision.mockResolvedValue({ kind: 'fresh', siteId: '20' });
        clientForUser.mockResolvedValue({ getProducts: async () => [product(25)],
            getEnergySiteInfo: async () => { throw new Error('unavailable'); } });
        expect(await service().syncLogin('buyer', [product(20)], fetchedAt)).toEqual(['20']);
        expect(sites.suspendMember).toHaveBeenCalledWith('home', 'owner', '10', expect.any(Date));
        expect(sites.removeMemberIfMissing).not.toHaveBeenCalled();
    });

    it('suspends rather than deleting a missing mapping on a late pause', async () => {
        members.membersForUser.mockResolvedValue([{ site_id: 'old', tesla_energy_site_id: '10' }]);
        client.getEnergySiteInfo.mockResolvedValue({});
        members.commitDecision.mockRejectedValue({ code: 'GS001' });
        await service().syncLogin('user', [product(25)], fetchedAt);
        expect(sites.suspendMember).toHaveBeenCalledTimes(1);
        expect(sites.removeMemberIfMissing).not.toHaveBeenCalled();
    });

    it('joins only after an existing member’s own product list confirms their mapping', async () => {
        const member = { site_id: 'home', user_id: 'owner', tesla_energy_site_id: '10',
            is_active: true, refresh_token: 'r', auth_status: 'active', tesla_refresh_state: 'ready' };
        members.membersForHardware.mockResolvedValue([member]);
        members.commitDecision.mockResolvedValue({ kind: 'joined', siteId: 'home' });
        clientForUser.mockResolvedValue({ getProducts: async () => [product(10)] });
        expect(await service().syncLogin('invited', [product(20)], fetchedAt)).toEqual(['home']);
        expect(clientForUser).toHaveBeenCalledWith('owner');
        expect(members.commitDecision).toHaveBeenCalledWith(expect.objectContaining({
            verifiedSiteId: 'home', teslaId: '20', hardwareId: 'hardware-1',
        }));
        expect(importer.ensureSite).not.toHaveBeenCalled();
    });

    it('finishes the initial import when rejoining a retained placeholder that never got a tariff', async () => {
        members.commitDecision.mockResolvedValue({ kind: 'joined', siteId: '20' });
        sites.needsInitialImport.mockResolvedValue(true);
        expect(await service().syncLogin('user', [product(20)], fetchedAt)).toEqual(['20']);
        expect(sites.needsInitialImport).toHaveBeenCalledWith('20');
        expect(importer.ensureSite).toHaveBeenCalledWith('20');
    });

    it('preserves the member during a re-invite with a new Tesla ID', async () => {
        members.membersForUser.mockResolvedValueOnce([{ site_id: 'home', tesla_energy_site_id: '10' }])
            .mockResolvedValueOnce([{ site_id: 'home', tesla_energy_site_id: '20' }]);
        members.commitDecision.mockResolvedValue({ kind: 'reinvite', siteId: 'home' });
        expect(await service().syncLogin('user', [product(20)], fetchedAt)).toEqual(['home']);
        expect(sites.removeMemberIfMissing).not.toHaveBeenCalled();
        expect(importer.ensureSite).not.toHaveBeenCalled();
    });

    it('removes a missing member after an empty successful list', async () => {
        members.membersForUser.mockResolvedValue([{ site_id: 'home', tesla_energy_site_id: '10' }]);
        expect(await service().syncLogin('user', [], fetchedAt)).toEqual([]);
        expect(sites.removeMemberIfMissing).toHaveBeenCalledWith('home', 'user', '10', fetchedAt);
    });

    it('fails login rather than creating a duplicate when a live member check fails', async () => {
        members.membersForHardware.mockResolvedValue([{ site_id: 'home', user_id: 'owner',
            tesla_energy_site_id: '10', is_active: true, refresh_token: 'r',
            auth_status: 'active', tesla_refresh_state: 'ready' }]);
        clientForUser.mockResolvedValue({ getProducts: async () => { throw new Error('Tesla unavailable'); } });
        await expect(service().syncLogin('invited', [product(20)], fetchedAt)).rejects.toThrow('Tesla unavailable');
        expect(members.commitDecision).not.toHaveBeenCalled();
    });
});

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { signSiteToken, verifySiteToken } from './auth-jwt';
import { SiteService } from './site-service';
import { TeslaClient } from './tesla-client';
import { SiteRepo } from './site-repo';
import { Site } from './db';
import { isSessionRevoked } from './session-revocation-repo';

vi.mock('./session-revocation-repo', () => ({ isSessionRevoked: vi.fn().mockResolvedValue(false) }));

// Mock dependencies
const activeUser = async () => ({ isActive: true, sessionVersion: 0, roles: ['user'] });
const activeAdmin = async () => ({ isActive: true, sessionVersion: 0, roles: ['admin'] });
let siteTable: Site[] = [];
const mockEnergyRepo = {
    getSiteIdsForUser: vi.fn(async (userId: string) => siteTable.filter(site => site.user_id === userId).map(site => site.id)),
    getSitesForUser: vi.fn(async (userId: string) => siteTable.filter(site => site.user_id === userId)),
    getSites: vi.fn(async () => { throw new Error('all-sites loader must not be called'); }),
    getSitesByIds: vi.fn(async (ids: string[]) => siteTable.filter(site => ids.includes(site.id))),
} as unknown as SiteRepo;

describe('Admin Authorization', () => {

    describe('JWT Roles', () => {
        it('should include roles in signed token', () => {
            const token = signSiteToken(['site1'], ['admin'], 'u1');
            const decoded = verifySiteToken(token);
            expect(decoded).not.toBeNull();
            expect(decoded?.sites).toEqual(['site1']);
            expect(decoded?.roles).toEqual(['admin']);
        });

        it('preserves empty roles', () => {
            const token = signSiteToken(['site1'], [], 'u1'); // No roles
            const decoded = verifySiteToken(token);
            expect(decoded?.roles).toEqual([]);
        });
    });

    describe('SiteService Admin Access', () => {
        let siteService: SiteService;

        beforeEach(() => {
            vi.clearAllMocks();
            siteTable = [{ id: 'site1', user_id: 'u1' } as Site];
        });

        it('rejects a revoked admin session for both access and listing', async () => {
            const token = signSiteToken(['site1'], ['admin'], 'u1');
            const service = new SiteService({
                getAuthState: activeAdmin,
                siteRepo: mockEnergyRepo,
                siteAuthToken: token,
            });
            vi.mocked(isSessionRevoked).mockResolvedValueOnce(true).mockResolvedValueOnce(true);
            expect(await service.validateSiteAccess('site1')).toBe(false);
            await expect(service.getAuthorizedSites()).rejects.toThrow('Revoked session');
        });

        it('denies an admin outside their own sites', async () => {
            const token = signSiteToken(['site1'], ['admin'], 'u1');
            siteService = new SiteService({
                getAuthState: activeAdmin,
                siteRepo: mockEnergyRepo,
                siteAuthToken: token
            });

            const hasAccess = await siteService.validateSiteAccess('site2');
            expect(hasAccess).toBe(false);
        });

        it('should NOT allow non-admin to access other sites', async () => {
            const token = signSiteToken(['site1'], ['user'], 'u1');
            // Mock API response to also NOT contain 'site2'
            const mockClient = {
                getProducts: vi.fn().mockResolvedValue([{ energy_site_id: 'site1' }])
            };

            siteService = new SiteService({
                getAuthState: activeUser,
                siteRepo: mockEnergyRepo,
                siteAuthToken: token,
                teslaClient: mockClient as unknown as Pick<TeslaClient, 'getProducts'>
            });

            const hasAccess = await siteService.validateSiteAccess('site2');
            expect(hasAccess).toBe(false);
        });

        it('should allow non-admin to access their own sites', async () => {
            const token = signSiteToken(['site1'], ['user'], 'u1');
            siteService = new SiteService({
                getAuthState: activeUser,
                siteRepo: mockEnergyRepo,
                siteAuthToken: token
            });

            const hasAccess = await siteService.validateSiteAccess('site1');
            expect(hasAccess).toBe(true);
        });

        it('should return only owned sites for admin in getAuthorizedSites', async () => {
            const allSites: Site[] = [
                { id: 'site1', name: 'Site 1', user_id: 'u1', updated: new Date(), installed: new Date(), timezone: 'UTC', json: {}, billing_start_day: 1 },
                { id: 'site2', name: 'Site 2', user_id: 'u2', updated: new Date(), installed: new Date(), timezone: 'UTC', json: {}, billing_start_day: 1 }
            ];
            siteTable = allSites;

            // Admin token with ONLY site1
            const token = signSiteToken(['site1'], ['admin'], 'u1');
            siteService = new SiteService({
                getAuthState: activeAdmin,
                siteRepo: mockEnergyRepo,
                siteAuthToken: token
            });

            const authorizedSites = await siteService.getAuthorizedSites();
            expect(authorizedSites).toHaveLength(1);
            expect(authorizedSites[0].id).toBe('site1');
        });

        it('should return only owned sites for non-admin in getAuthorizedSites', async () => {
            const allSites: Site[] = [
                { id: 'site1', name: 'Site 1', user_id: 'u1', updated: new Date(), installed: new Date(), timezone: 'UTC', json: {}, billing_start_day: 1 },
                { id: 'site2', name: 'Site 2', user_id: 'u2', updated: new Date(), installed: new Date(), timezone: 'UTC', json: {}, billing_start_day: 1 }
            ];
            siteTable = allSites;

            const token = signSiteToken(['site1'], ['user'], 'u1');
            siteService = new SiteService({
                getAuthState: activeUser,
                siteRepo: mockEnergyRepo,
                siteAuthToken: token
            });

            const authorizedSites = await siteService.getAuthorizedSites();
            expect(authorizedSites).toHaveLength(1);
            expect(authorizedSites[0].id).toBe('site1');
        });
    });
});

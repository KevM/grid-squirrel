import { TrmnlInstallation } from '@/lib/db';
import { TrmnlInstallationRepo, type LoosePendingClaim, type PendingLookup } from './trmnl-installation-repo';

export class TrmnlService {
    private dbRepo = new TrmnlInstallationRepo();

    async createInstallation(
        siteId: string,
        uuid: string | null = null,
        pluginSettingId: number | null = null,
        details: unknown = null,
        accessToken: string | null = null,
        installedByUserId: string | null = null,
        options?: { allowedExistingSiteIds?: string[] | null; pluginSettingIdVerified?: boolean }
    ): Promise<number | null> {
        return this.dbRepo.create(siteId, uuid, pluginSettingId, details, accessToken, installedByUserId, options);
    }

    async getInstallationById(id: number): Promise<TrmnlInstallation | undefined> {
        return this.dbRepo.findById(id);
    }

    async updateWebhookMetadata(
        id: number,
        uuid: string,
        expectedSiteId: string,
        pluginSettingId: number,
        json: unknown
    ): Promise<boolean> {
        return this.dbRepo.updateWebhookMetadata(id, uuid, expectedSiteId, pluginSettingId, json);
    }

    async getInstallationByUuid(uuid: string, options: { includeTokens?: boolean } = {}): Promise<TrmnlInstallation | undefined> {
        return this.dbRepo.findByUuid(uuid, options);
    }

    async getInstallationBySiteId(siteId: string, options: { includeTokens?: boolean } = {}): Promise<TrmnlInstallation | undefined> {
        return this.dbRepo.findBySiteId(siteId, options);
    }

    async getInstallationsBySiteId(siteId: string, options: { includeTokens?: boolean } = {}): Promise<TrmnlInstallation[]> {
        return this.dbRepo.findAllBySiteId(siteId, options);
    }

    async deleteInstallation(uuid: string, token: string) {
        return this.dbRepo.deleteIfTokenMatches(uuid, token);
    }

    async exchangeCodeForToken(code: string): Promise<{ access_token: string, user_uuid?: string, uuid?: string, user?: { uuid?: string } }> {
        const response = await fetch('https://trmnl.com/oauth/token', {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({ code }).toString()
        });

        if (!response.ok) {
            throw Object.assign(new Error('TRMNL exchange failed'), { status: response.status });
        }

        const data = await response.json();
        return data;
    }

    async getInstallationByPendingPluginId(pluginSettingId: number, token?: string): Promise<PendingLookup> {
        return this.dbRepo.findPendingByPluginId(pluginSettingId, token);
    }

    async getLatestLoosePendingInstallation(): Promise<TrmnlInstallation | undefined> {
        return this.dbRepo.findLatestLoosePending();
    }

    async getRecentLoosePendingInstallations(maxAgeMs?: number): Promise<TrmnlInstallation[]> {
        return this.dbRepo.findRecentLoosePending(maxAgeMs);
    }

    async claimPendingInstallationById(
        id: number, uuid: string, pluginSettingId: number, json: unknown, loose?: LoosePendingClaim
    ): Promise<boolean> {
        return this.dbRepo.claimPendingById(id, uuid, pluginSettingId, json, loose);
    }
}

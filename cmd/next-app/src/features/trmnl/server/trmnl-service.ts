export {
    create as createInstallation, updateWebhookMetadata,
    findById as getInstallationById, findByUuid as getInstallationByUuid,
    findBySiteId as getInstallationBySiteId, findAllBySiteId as getInstallationsBySiteId,
    deleteIfTokenMatches as deleteInstallation, claimPendingById as claimPendingInstallationById,
    findPendingByPluginId as getInstallationByPendingPluginId,
    findRecentLoosePending as getRecentLoosePendingInstallations,
} from './trmnl-installation-repo';

export async function exchangeCodeForToken(code: string): Promise<{ access_token: string, user_uuid?: string, uuid?: string, user?: { uuid?: string } }> {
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

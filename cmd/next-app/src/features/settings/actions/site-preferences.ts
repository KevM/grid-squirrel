'use server';

import { RENDERER_IDS } from '@/lib/sankey/renderers/registry';
import { SiteRepo } from '@/lib/site-repo';
import { revalidatePath } from 'next/cache';
import { verifySiteAccess } from '@/lib/auth-checks';
import { parseBillingDay } from '@/features/billing/domain/billing-cycle';

function siteIdFrom(formData: FormData): string {
    const id = formData.get('siteId');
    if (typeof id !== 'string' || !id) throw new Error('Missing site ID');
    return id;
}

async function saveSetting(siteId: string, write: (repo: SiteRepo) => Promise<unknown>) {
    if (!await verifySiteAccess(siteId)) throw new Error('Unauthorized');
    await write(new SiteRepo());
    revalidatePath(`/site/${siteId}/settings`);
    revalidatePath(`/site/${siteId}`);
}

export async function updateBillingStartDay(formData: FormData) {
    const siteId = siteIdFrom(formData);
    const day = parseBillingDay(formData.get('billingStartDay'));

    if (day === null) {
        throw new Error('Invalid day');
    }

    await saveSetting(siteId, repo => repo.updateSiteBillingDay(siteId, day));
}

export async function updateTimezoneDisplayMode(formData: FormData) {
    const siteId = siteIdFrom(formData);
    const mode = formData.get('displayMode');

    if (mode !== 'SITE' && mode !== 'BROWSER') {
        throw new Error('Invalid arguments');
    }

    await saveSetting(siteId, repo => repo.updateSiteTimezoneDisplayMode(siteId, mode));
}

export async function updateSankeyRenderer(formData: FormData) {
    const siteId = siteIdFrom(formData);
    const rendererId = formData.get('rendererId');

    if (typeof rendererId !== 'string' || !RENDERER_IDS.includes(rendererId)) {
        throw new Error('Invalid arguments');
    }

    await saveSetting(siteId, repo => repo.updateSiteSankeyRenderer(siteId, rendererId));
    revalidatePath(`/site/${siteId}/live`);
}

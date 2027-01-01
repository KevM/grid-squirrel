import { updateBillingStartDay } from '@/features/settings/actions/site-preferences';
import { saveHomeLocation, type SelectedLocationValue } from '@/features/solar/home-location-client';

/** History must start with the chosen billing day and any pending solar location already saved. */
export async function completeSiteSetup(siteId: string, billingDay: number, location: SelectedLocationValue | null) {
    const form = new FormData();
    form.set('siteId', siteId);
    form.set('billingStartDay', String(billingDay));
    await updateBillingStartDay(form);

    if (location) {
        const saved = await saveHomeLocation(siteId, location);
        if (!saved.ok) throw new Error('Could not save location.');
    }

    const started = await fetch(`/api/site/${encodeURIComponent(siteId)}/onboarding/restart`, {
        method: 'POST',
        credentials: 'include',
    });
    if (!started.ok) throw new Error('Could not start history loading.');
}

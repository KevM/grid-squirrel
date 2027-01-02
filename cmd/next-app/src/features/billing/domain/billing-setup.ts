export function billingSetup(site: { tariffs?: readonly unknown[]; billing_start_day_confirmed_at?: Date | null }) {
    return {
        hasTariff: Array.isArray(site.tariffs) && site.tariffs.length > 0,
        billingDayConfirmed: site.billing_start_day_confirmed_at != null,
    };
}

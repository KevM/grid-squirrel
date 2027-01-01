import type { SiteWithTariffs } from '@/lib/db-types';
import { readCurrentBilling } from '@/features/billing/server/current-billing-service';
import { loadHouseholdPatternForSite } from '@/features/load-planning/server/household-pattern-service';
import { getSolarForecastForSite } from '@/features/solar/server/solar-forecast-service';
import { logEvent, timePageStage } from '@/lib/observability';
import { EV_FORECAST_BILLING_OPTIONS, getEvCalendarForecastForSite } from '@/features/ev-calendar/server/ev-calendar-forecast-service';
import { SmartShiftJobsRepo } from '@/features/load-planning/server/jobs-repo';
import { evaluateSmartShiftForSite } from './evaluate';
import { buildSmartShiftPresentation } from '../presentation/build-presentation';

export async function loadSmartShiftTab(
    site: Pick<SiteWithTariffs, 'id' | 'name' | 'timezone' | 'tariffs' | 'json'>,
    options: {
        jobPick: string | null;
        memberId: Promise<string | undefined>;
        scheduleBackground: (fn: () => Promise<void>) => void;
    },
) {
    const { id } = site;
    const { scheduleBackground } = options;
    const now = new Date();
    // Start shared reads once so Smart Shift and the EV calendar forecast don't duplicate DB work.
    const billing = timePageStage('currentBillingMs', () => readCurrentBilling(id, EV_FORECAST_BILLING_OPTIONS));
    const householdPattern = timePageStage('patternMs', () => loadHouseholdPatternForSite({ id: site.id, timezone: site.timezone }, now));
    const solarForecast = timePageStage('solarForecastMs', () => getSolarForecastForSite(
        { id: site.id, timezone: site.timezone },
        { now, allowBlockingRefresh: false, scheduleBackground },
    )).catch(() => {
        logEvent('warn', 'site.forecast.failed', { siteId: id });
        return { status: 'none' as const };
    });
    const jobs = timePageStage('jobsMs', () => new SmartShiftJobsRepo().listOrSeed(id));
    // Observe rejections without changing what consumers await, so an early return never leaves an unhandled rejection.
    void Promise.allSettled([billing, householdPattern, solarForecast, jobs]);
    const shared = { now, site, billing, householdPattern, solarForecast, jobs, scheduleBackground };
    const [smartShiftModel, evForecast] = await Promise.all([
        timePageStage('smartShiftMs', () => evaluateSmartShiftForSite(id, { ...shared, jobPick: options.jobPick })),
        timePageStage('evForecastMs', async () => getEvCalendarForecastForSite(id, {
            ...shared,
            memberId: await options.memberId,
            syncIfStale: true,
            allowBlockingSync: false,
        }).catch(() => null)),
    ]);
    const smartShiftPresentation = smartShiftModel ? buildSmartShiftPresentation(smartShiftModel) : null;
    return { smartShiftModel, smartShiftPresentation, evForecast };
}

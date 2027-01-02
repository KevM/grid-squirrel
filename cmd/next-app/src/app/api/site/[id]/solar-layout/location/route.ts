import { authorizeSiteWrite, json, readWriteBody } from '../../site-write';
import { solarResponse } from '../response';
import { type NextRequest } from 'next/server';
import { formatSiteDate } from '@/lib/date-utils';
import { HistoryOnboardingRepo } from '@/lib/history-onboarding-repo';
import { observeRoute } from '@/lib/observability';
import { validateSiteRateCountryInput } from '@/features/rate-plans/domain/rate-plan-eligibility';
import { SiteRepo } from '@/lib/site-repo';
import { SolarLayoutRepo } from '@/features/solar/server/solar-layout-repo';
import { SolarLayoutValidationError, validateCoordinates, validateLocationSource } from '@/features/solar/domain/layout-validation';
import { loadSolarSystemBody } from '@/features/solar/server/solar-system-body';
import { TariffTimelineRepo } from '@/features/rate-plans/server/tariff-timeline-repo';

export const dynamic = 'force-dynamic';

export function PUT(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  return observeRoute('/api/site/[id]/solar-layout/location', async () => {
    const access = await authorizeSiteWrite(req, context, 'required');
    if (access.response) return access.response;
    const { siteId, user } = access;

    const parsed = await readWriteBody(req, 'require-json');
    if (parsed.response) return parsed.response;
    const { body } = parsed;

    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return json({ error: 'Invalid location payload.' }, 400);
    }

    const payload = body as Record<string, unknown>;
    try {
      const coords = validateCoordinates(payload.latitude, payload.longitude);
      const source = validateLocationSource(payload.source ?? 'searched');

      const site = await new SiteRepo().getSite(siteId);
      if (!site) {
        return json({ error: 'Site not found' }, 404);
      }

      const layoutRepo = new SolarLayoutRepo();
      const onboardingRepo = new HistoryOnboardingRepo();
      const solarLayout = await layoutRepo.setLocation(siteId, { ...coords, source });
      // A coordinate change clears the detected layout, so detection must run again.
      await onboardingRepo.reactivateForLocationChange(siteId, { layoutCleared: solarLayout.result === null });

      if (typeof payload.countryCode === 'string' && payload.countryCode.trim()) {
        const validatedCountry = validateSiteRateCountryInput({
          countryCode: payload.countryCode.trim().toUpperCase(),
          source: 'solar_location',
        });
        await new TariffTimelineRepo().setSiteRateCountry(siteId, user.id, validatedCountry);
      }

      let onboarding = await onboardingRepo.getBySiteId(siteId);
      if (!onboarding && typeof onboardingRepo.ensureActive === 'function') {
        onboarding = await onboardingRepo.ensureActive(siteId, formatSiteDate(new Date(), site.timezone));
      }
      const body = await loadSolarSystemBody(site, { solarLayout, onboarding });

      return solarResponse(body);
    } catch (error) {
      if (error instanceof SolarLayoutValidationError) {
        return json({ error: error.message }, 400);
      }
      return json({ error: 'Could not save site location.' }, 500);
    }
  })(req);
}

export function DELETE(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  return observeRoute('/api/site/[id]/solar-layout/location', async () => {
    const access = await authorizeSiteWrite(req, context);
    if (access.response) return access.response;
    const { siteId } = access;

    const site = await new SiteRepo().getSite(siteId);
    if (!site) {
      return json({ error: 'Site not found' }, 404);
    }

    const solarLayout = await new SolarLayoutRepo().clearLocation(siteId);
    return solarResponse(await loadSolarSystemBody(site, { solarLayout }));
  })(req);
}

import { authorizeSiteWrite, json, readWriteBody } from '../../site-write';
import { solarResponse } from '../response';
import { type NextRequest } from 'next/server';
import { formatSiteDate } from '@/lib/date-utils';
import { HistoryOnboardingRepo } from '@/lib/history-onboarding-repo';
import { observeRoute } from '@/lib/observability';
import { SiteRepo } from '@/lib/site-repo';
import { SolarLayoutRepo } from '@/features/solar/server/solar-layout-repo';
import { SolarLayoutValidationError } from '@/features/solar/domain/layout-validation';
import { validateSolarSetupUpload } from '@/features/solar/domain/setup-upload';
import { loadSolarSystemBody } from '@/features/solar/server/solar-system-body';

export const dynamic = 'force-dynamic';

/**
 * One-time upload of the phone's on-device solar setup. Each group is validated
 * on its own: an invalid group is reported in `rejected` and the rest still
 * applies. It always starts server onboarding, even when nothing applies, so a
 * phone-only site onboards with the app closed.
 */
export function POST(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  return observeRoute('/api/site/[id]/solar-layout/import', async () => {
    const access = await authorizeSiteWrite(req, context);
    if (access.response) return access.response;
    const { siteId } = access;

    const parsed = await readWriteBody(req, 'require-json');
    if (parsed.response) return parsed.response;
    const { body } = parsed;

    try {
      const { upload, rejected } = validateSolarSetupUpload(body);

      const site = await new SiteRepo().getSite(siteId);
      if (!site) {
        return json({ error: 'Site not found' }, 404);
      }

      const hasGroups =
        upload.location !== undefined || upload.manualLayout !== undefined || upload.result !== undefined;
      const imported = hasGroups ? await new SolarLayoutRepo().importSetup(siteId, upload) : undefined;
      const applied = imported?.applied ?? { location: false, manualLayout: false, result: false };

      const onboardingRepo = new HistoryOnboardingRepo();
      if (applied.location) {
        await onboardingRepo.reactivateForLocationChange(siteId, { layoutCleared: false });
      }
      let onboarding;
      if (site.timezone) {
        onboarding = await onboardingRepo.ensureActive(siteId, formatSiteDate(new Date(), site.timezone));
      } else {
        console.warn(`Solar setup import for site ${siteId}: no timezone, onboarding not activated`);
      }

      const systemBody = await loadSolarSystemBody(site, {
        ...(imported ? { solarLayout: imported.row } : {}),
        onboarding,
      });
      return solarResponse(systemBody, { applied, rejected });
    } catch (error) {
      if (error instanceof SolarLayoutValidationError) {
        return json({ error: error.message }, 400);
      }
      return json({ error: 'Could not import solar setup.' }, 500);
    }
  })(req);
}

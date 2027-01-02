import { authorizeSiteWrite, json, readWriteBody } from '../../site-write';
import { solarResponse } from '../response';
import { type NextRequest } from 'next/server';
import { observeRoute } from '@/lib/observability';
import { SiteRepo } from '@/lib/site-repo';
import { SolarLayoutRepo } from '@/features/solar/server/solar-layout-repo';
import { SolarLayoutValidationError } from '@/features/solar/domain/layout-validation';
import { validateManualSolarLayout } from '@/features/solar/domain/manual-layout';
import { loadSolarSystemBody } from '@/features/solar/server/solar-system-body';

export const dynamic = 'force-dynamic';

export function PUT(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  return observeRoute('/api/site/[id]/solar-layout/manual', async () => {
    const access = await authorizeSiteWrite(req, context);
    if (access.response) return access.response;
    const { siteId } = access;

    const parsed = await readWriteBody(req, 'optional');
    if (parsed.response) return parsed.response;
    const { body } = parsed;

    const site = await new SiteRepo().getSite(siteId);
    if (!site) {
      return json({ error: 'Site not found' }, 404);
    }

    try {
      const validated = validateManualSolarLayout(body);
      const layoutRepo = new SolarLayoutRepo();
      const solarLayout = await layoutRepo.setManualLayout(siteId, validated);
      return solarResponse(await loadSolarSystemBody(site, { solarLayout }));
    } catch (error) {
      if (error instanceof SolarLayoutValidationError) {
        return json({ error: error.message }, 400);
      }
      return json({ error: 'Could not save solar system details.' }, 500);
    }
  })(req);
}

export function DELETE(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  return observeRoute('/api/site/[id]/solar-layout/manual', async () => {
    const access = await authorizeSiteWrite(req, context);
    if (access.response) return access.response;
    const { siteId } = access;

    const site = await new SiteRepo().getSite(siteId);
    if (!site) {
      return json({ error: 'Site not found' }, 404);
    }

    const solarLayout = await new SolarLayoutRepo().setManualLayout(siteId, null);
    return solarResponse(await loadSolarSystemBody(site, { solarLayout }));
  })(req);
}

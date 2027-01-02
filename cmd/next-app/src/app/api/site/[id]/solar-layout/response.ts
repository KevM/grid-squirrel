import { solarSystemEtag, type SolarSystemBody } from '@/features/solar/server/solar-system-body';
import { json } from '../site-write';

// Import feedback is specific to the request. The validator describes only the stored system.
export function solarResponse(body: SolarSystemBody, feedback?: { applied: unknown; rejected: unknown }) {
  return json(feedback ? { ...body, ...feedback } : body, 200, { ETag: solarSystemEtag(body) });
}

import { abortable } from './io-deadline';
import { parseTesla421, type Tesla421Kind } from './tesla-region';
import { TeslaApiError, TeslaAuthError, TeslaRegionError } from './tesla-fleet-errors';

/** Only an allowlisted, different host may receive a retry, once per request. */
export function fleetRedirect(errorBody: string, requestBaseUrl: string, regionRetried: boolean): string {
    const parsed = parseTesla421(errorBody);
    const kind: Tesla421Kind = parsed.kind === 'out-of-region' && !parsed.baseUrl
        ? 'unknown'
        : parsed.kind;

    if (kind === 'out-of-region' && !regionRetried
        && parsed.baseUrl && parsed.baseUrl !== requestBaseUrl) {
        return parsed.baseUrl;
    }

    if (kind === 'partner-not-registered') {
        console.error(
            `[TeslaClient] Tesla partner app is not registered for ${requestBaseUrl}. Register the app for this region.`
        );
    } else if (kind === 'out-of-region') {
        console.warn(
            `[TeslaClient] Tesla 421 did not resolve to a different host than ${requestBaseUrl}`
        );
    } else {
        console.warn('[TeslaClient] Tesla 421 named no supported regional host');
    }
    throw new TeslaRegionError(kind, requestBaseUrl);
}

export async function readFleetResponse<T>(response: Response): Promise<T> {
    if (response.ok) return abortable(response.json());
    const body = await abortable(response.text());
    const shortBody = body.length > 200 ? body.substring(0, 200) + '...' : body;
    const message = `Tesla API Error: ${response.status} ${shortBody}`;
    if (response.status === 401 || response.status === 403) {
        throw new TeslaAuthError(message, response.status);
    }
    throw new TeslaApiError(message, response.status);
}

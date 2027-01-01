export interface SelectedLocationValue {
  latitude: number;
  longitude: number;
  source: 'device' | 'searched';
  countryCode?: string | null;
  label?: string;
}

const locationUrl = (siteId: string) => `/api/site/${encodeURIComponent(siteId)}/solar-layout/location`;

/** Persist only the fields accepted by the location route. Labels stay in the browser. */
export function saveHomeLocation(siteId: string, { latitude, longitude, source, countryCode }: SelectedLocationValue) {
  return fetch(locationUrl(siteId), {
    method: 'PUT',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ latitude, longitude, source, ...(countryCode ? { countryCode } : {}) }),
  });
}

export function clearHomeLocation(siteId: string) {
  return fetch(locationUrl(siteId), { method: 'DELETE', credentials: 'include' });
}

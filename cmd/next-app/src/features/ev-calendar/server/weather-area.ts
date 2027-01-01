import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { brotliDecompressSync } from 'node:zlib';
import type { LatLng } from '../contracts/map';

const states = new Set(('AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT ' +
    'NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY PR').split(' '));

type Areas = Record<string, [number, number] | null>;

// Only public Census points are cached here. Never index a user's location text or map results.
let areas: Areas | undefined;
function weatherAreas(): Areas {
    if (!areas) {
        try {
            const bytes = readFileSync(join(process.cwd(), 'src/features/ev-calendar/server/weather-areas.json.br'));
            areas = JSON.parse(brotliDecompressSync(bytes).toString()) as Areas;
        } catch {
            // An unavailable index must not prevent maps or calendar-supplied forecasts.
            areas = {};
        }
    }
    return areas;
}

export function weatherArea(location: string): LatLng | undefined {
    const parts = location.toUpperCase().split(',').map(part => part.trim());
    if (/^(US|USA|UNITED STATES( OF AMERICA)?)$/.test(parts.at(-1) ?? '')) parts.pop();
    const region = /^([A-Z]{2})(?:\s+(\d{5})(?:-\d{4})?)?$/.exec(parts.pop() ?? '');
    if (!region || !states.has(region[1])) return;
    const [, state, zip] = region;
    const index = weatherAreas();
    const city = parts.pop()?.replace(/\s+/g, ' ');
    const center = index[state + ':' + city];
    const postal = zip ? index[zip] : undefined;
    // Don't let a mistyped ZIP override an explicit city hundreds of miles away.
    if (center && postal && (Math.abs(center[0] - postal[0]) > 1 || Math.abs(center[1] - postal[1]) > 1)) return;
    const point = postal ?? center;
    if (point) return { latitude: point[0], longitude: point[1] };
}

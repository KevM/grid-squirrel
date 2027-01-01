// Regenerate the offline US weather index with npx tsx scripts/build-weather-areas.ts.
import 'dotenv/config';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { brotliCompressSync } from 'node:zlib';

const source = 'https://www2.census.gov/geo/docs/maps-data/data/gazetteer/2025_Gazetteer/';
const areas = new Map<string, [number, number] | null>();

async function addAreas(kind: 'place' | 'zcta', checksum: string) {
    const response = await fetch(source + '2025_Gaz_' + kind + '_national.zip');
    if (!response.ok) throw new Error('Could not download ' + kind);
    const input = Buffer.from(await response.arrayBuffer());
    if (createHash('sha256').update(input).digest('hex') !== checksum) throw new Error('Unexpected ' + kind + ' archive');
    const text = execFileSync('bsdtar', ['-xOf', '-'], { input, maxBuffer: 16_000_000, encoding: 'utf8' });
    for (const row of text.trim().split('\n').slice(1)) {
        const columns = row.trim().split('|');
        const latitude = Number(columns.at(-2));
        const longitude = Number(columns.at(-1));
        if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) throw new Error('Missing coordinates');
        const city = columns[4].replace(/ (city|town|village|borough|municipality|CDP)$/, '');
        const key = kind === 'place' ? columns[0] + ':' + city.toUpperCase() : columns[0];
        // Never choose arbitrarily between places sharing a name in the same state.
        areas.set(key, areas.has(key) ? null : [Number(latitude.toFixed(2)), Number(longitude.toFixed(2))]);
    }
}

async function build() {
    await addAreas('place', '49644173a453469d9bd77fb7a493b027f87567e209edaf2078aac7543ac2ee29');
    await addAreas('zcta', '51516a4283bab5cd2376eec75609ddc4b363a18297e8adeeaac7b03cf7c84dbe');
    const data = JSON.stringify(Object.fromEntries(areas));
    writeFileSync('src/features/ev-calendar/server/weather-areas.json.br', brotliCompressSync(data));
}

void build();

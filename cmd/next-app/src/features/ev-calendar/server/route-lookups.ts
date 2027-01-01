import type { LocatedPlace } from '../contracts/map';

const ROUTER_CONCURRENCY = 6;

export async function mapRoutes<T, R>(
    items: readonly T[],
    worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
    if (items.length === 0) return [];
    const results = new Array<R>(items.length);
    let cursor = 0;
    const workers = Array.from({ length: Math.min(ROUTER_CONCURRENCY, items.length) }, async () => {
        while (cursor < items.length) {
            const index = cursor;
            cursor += 1;
            results[index] = await worker(items[index], index);
        }
    });
    await Promise.all(workers);
    return results;
}

// Keep exact address strings and provider results local to this batch.
// The caller decides whether a provider error aborts sync or skips a map pin.
export async function locatePlaces(
    locations: readonly string[],
    locate: (location: string) => Promise<LocatedPlace | null>,
) {
    const unique = [...new Set(locations)];
    const entries = await mapRoutes(unique, async location => [location, await locate(location)] as const);
    return new Map(entries);
}

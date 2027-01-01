import { expect, it } from 'vitest';
import { matchesForecastBasis, type SiteForecastBasis } from './forecast-basis';

const basis: SiteForecastBasis = {
    calendars: 'first:1,second:2',
    excludedKeys: new Set(['a:car', 'b:car']),
    ignoredLocationHashes: new Set(['first:place']),
    chainOverrides: new Map([['c:car', false]]),
};

it('accepts equivalent inputs from a separate read in a different order', () => {
    expect(matchesForecastBasis(basis, {
        ...basis,
        excludedKeys: new Set(['b:car', 'a:car']),
        chainOverrides: new Map([['c:car', false]]),
    })).toBe(true);
});

it('rejects changes even if the number of trips and ignored places stays the same', () => {
    for (const change of [
        { calendars: 'first:1,second:3' },
        { excludedKeys: new Set(['a:car', 'b:van']) },
        { ignoredLocationHashes: new Set(['second:place']) },
        { chainOverrides: new Map([['c:car', true]]) },
        { chainOverrides: undefined },
    ]) {
        expect(matchesForecastBasis(basis, { ...basis, ...change })).toBe(false);
    }
});

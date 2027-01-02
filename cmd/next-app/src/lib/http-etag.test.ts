import { describe, expect, it } from 'vitest';
import { ifNoneMatchMatches, requestMatchesETag } from './http-etag';

describe('conditional API reads', () => {
  it('compares weak tags on either side, including tag lists', () => {
    expect(ifNoneMatchMatches('"other", "v1"', 'W/"v1"')).toBe(true);
    expect(ifNoneMatchMatches('W/"v1"', '"v1"')).toBe(true);
    expect(ifNoneMatchMatches('W/"V1"', '"v1"')).toBe(false);
  });

  it('preserves the day refresh wildcard rule', () => {
    expect(ifNoneMatchMatches('"other", *', '"v1"')).toBe(true);
    expect(ifNoneMatchMatches('"other", *', '"v1"', { standaloneWildcard: true })).toBe(false);
  });

  it('limits lenient weak prefixes to billing and rate plans', () => {
    const headers = new Headers({ 'If-None-Match': 'W/ "v1"' });
    expect(requestMatchesETag({ headers }, '"v1"')).toBe(true);
    expect(ifNoneMatchMatches('W/ "v1"', '"v1"')).toBe(false);
  });
});

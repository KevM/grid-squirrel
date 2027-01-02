import { describe, expect, it } from 'vitest';
import { isJsonContentType } from './json-content-type';

describe('isJsonContentType', () => {
    it.each([
        ['application/json', true],
        ['Application/JSON ; charset=UTF-8', true],
        ['application/jsonp', false],
        ['text/plain; hint=application/json', false],
        ['application/problem+json', false],
        ['', false],
    ] as const)('checks the media type in %s', (value, expected) => {
        const headers = new Headers(value ? { 'content-type': value } : {});
        expect(isJsonContentType({ headers })).toBe(expected);
    });
});

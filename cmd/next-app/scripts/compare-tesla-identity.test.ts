import { describe, expect, it } from 'vitest';
import { compareTeslaIdentity } from './compare-tesla-identity';

function unsignedJwt(claims: Record<string, unknown>): string {
    const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
    return `${part({ alg: 'none' })}.${part(claims)}.`;
}

describe('compareTeslaIdentity', () => {
    it('reports equality without printing values', () => {
        const output = compareTeslaIdentity(
            unsignedJwt({ sub: 'subject-fixture-1', email: 'old.fixture@example.com' }),
            unsignedJwt({ sub: 'subject-fixture-1', email: 'new.fixture@example.com' }),
        );
        expect(output).toContain('sub equal: yes');
        expect(output).toContain('email equal: no');
        expect(output).not.toContain('subject-fixture-1');
        expect(output).not.toContain('fixture@example.com');
    });

    it('reports a differing sub', () => {
        const output = compareTeslaIdentity(unsignedJwt({ sub: 'a', email: 'x@example.com' }), unsignedJwt({ sub: 'b', email: 'x@example.com' }));
        expect(output).toContain('sub equal: no');
        expect(output).toContain('email equal: yes');
    });
});

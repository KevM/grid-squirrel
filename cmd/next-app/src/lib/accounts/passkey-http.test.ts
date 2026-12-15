import { NextRequest } from 'next/server';
import { describe, expect, it } from 'vitest';
import { readWebAuthnBody } from './passkey-http';

describe('readWebAuthnBody', () => {
    function read(id: string) {
        return readWebAuthnBody(new NextRequest('https://example.com', { method: 'POST', body: JSON.stringify({ id }) }));
    }

    it('bounds the credential ID before lookup', async () => {
        expect(await read('')).toBeNull();
        expect(await read('a'.repeat(1501))).toBeNull();
        const id = 'a'.repeat(1500);
        expect(await read(id)).toEqual({ id });
    });
});

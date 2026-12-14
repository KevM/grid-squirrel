/**
 * Step 0 check for the two-Tesla-app migration: does the same Tesla account present the same
 * identity to both apps?
 *
 *   npx tsx scripts/compare-tesla-identity.ts <old-app-id-token-file> <new-app-id-token-file>
 *
 * Each file holds the ID token (a JWT) from one fresh login of the same test account, one per
 * Tesla app. The tokens come from the operator's own logins, so they are decoded without
 * verification. Prints only whether `sub` and `email` match, never the values.
 */
import { readFileSync } from 'node:fs';

interface IdentityClaims {
    sub?: unknown;
    email?: unknown;
}

function decodeClaims(token: string): IdentityClaims {
    const payload = token.trim().split('.')[1];
    if (!payload) {
        throw new Error('Not a JWT');
    }
    return JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as IdentityClaims;
}

function equalClaim(a: unknown, b: unknown): 'yes' | 'no' {
    return a !== undefined && a === b ? 'yes' : 'no';
}

/** Compares the `sub` and `email` of two ID tokens; the result never contains either value. */
export function compareTeslaIdentity(oldToken: string, newToken: string): string {
    const oldClaims = decodeClaims(oldToken);
    const newClaims = decodeClaims(newToken);
    return [`sub equal: ${equalClaim(oldClaims.sub, newClaims.sub)}`, `email equal: ${equalClaim(oldClaims.email, newClaims.email)}`].join('\n');
}

if (process.argv[1]?.endsWith('compare-tesla-identity.ts')) {
    const [oldFile, newFile] = process.argv.slice(2);
    if (!oldFile || !newFile) {
        console.error('Usage: compare-tesla-identity.ts <old-id-token-file> <new-id-token-file>');
        process.exit(2);
    }
    console.log(compareTeslaIdentity(readFileSync(oldFile, 'utf8'), readFileSync(newFile, 'utf8')));
}

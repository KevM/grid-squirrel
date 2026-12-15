import { createHmac, randomBytes, randomInt } from 'node:crypto';
import { getAuthSecret } from '@/lib/auth-jwt';

export interface ChallengeSecrets {
    linkToken: string;
    code: string;
}

/** One link token (32 random bytes) and one six-digit code, both drawn from the OS CSPRNG. */
export function generateChallengeSecrets(): ChallengeSecrets {
    return {
        linkToken: randomBytes(32).toString('base64url'),
        code: String(randomInt(0, 1_000_000)).padStart(6, '0'),
    };
}

/**
 * Keyed hash of a link token or code, bound to its challenge id. Stored instead of the secret;
 * the key is AUTH_SECRET, so the hash is useless to anyone who reads the table alone.
 */
export function hashChallengeSecret(challengeId: string, secret: string): string {
    return createHmac('sha256', getAuthSecret()).update(`email-challenge:${challengeId}:${secret}`).digest('hex');
}

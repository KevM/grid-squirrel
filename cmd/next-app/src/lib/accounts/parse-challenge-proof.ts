import type { ChallengeProof } from './email-challenge-repo';

const MAX_RAW_CODE_LENGTH = 16;
const MAX_TOKEN_LENGTH = 64;

/** The challenge id and proof from a verify request body, or null when either is missing or oversized. */
export function parseChallengeProof(body: unknown): { challengeId: string; proof: ChallengeProof } | null {
    if (typeof body !== 'object' || body === null) return null;
    const { challengeId, code, token } = body as { challengeId?: unknown; code?: unknown; token?: unknown };
    if (typeof challengeId !== 'string' || challengeId.length > 64) return null;
    if (typeof token === 'string' && token.length > 0 && token.length <= MAX_TOKEN_LENGTH) {
        return { challengeId, proof: { kind: 'link', secret: token } };
    }
    if (typeof code === 'string' && code.length > 0 && code.length <= MAX_RAW_CODE_LENGTH) {
        // The repo does not normalise: spaces and dashes pasted with a code are dropped here.
        return { challengeId, proof: { kind: 'code', secret: code.replace(/\D/g, '') } };
    }
    return null;
}

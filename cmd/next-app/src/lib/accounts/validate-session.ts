import { validateSessionAgainstAuthState, verifySiteToken, type SessionAuthRejectionReason } from '../auth-jwt';
import { logSessionRejection } from '../observability';
import { isSessionRevoked } from '../session-revocation-repo';
import { getAuthState } from '../user-repo';

export interface ValidatedSession {
    userId: string;
    roles: string[];
    /** The session_version this session was validated at (DB-checked tokens only). */
    sessionVersion?: number;
    sessionId?: string;
    originalIat?: number;
}

type SessionCheck =
    | { session: ValidatedSession }
    | { session: null; reason: SessionAuthRejectionReason | 'invalid-token' };

/** Validate identity once per caller. Membership always comes from a separate current read. */
export async function validateSiteSession(token: string, readState = getAuthState): Promise<SessionCheck> {
    const decoded = verifySiteToken(token);
    if (!decoded?.sub) return { session: null, reason: 'invalid-token' };

    const [revoked, authState] = await Promise.all([
        decoded.sid ? isSessionRevoked(decoded.sid) : false,
        readState(decoded.sub),
    ]);
    const rejection = revoked ? 'revoked-session' : validateSessionAgainstAuthState(
        { sub: decoded.sub, sv: decoded.sv, orig_iat: decoded.orig_iat }, authState,
    );
    if (rejection || !authState) {
        const reason = rejection ?? 'missing-account';
        logSessionRejection(reason, decoded.sub);
        return { session: null, reason };
    }
    return {
        session: {
            userId: decoded.sub,
            roles: authState.roles,
            sessionVersion: decoded.sv ?? 0,
            sessionId: decoded.sid,
            originalIat: decoded.orig_iat,
        },
    };
}

import { lookupAccount } from './accounts/account-lookup';

export { getTeslaConnectionState, getGateState } from './accounts/account-lookup';
export { getAllUsers, getSiteMemberEmails, type UserWithSites } from './accounts/directory';
export { getAccountDetails, getConnectionClient, rememberMemberName, isNeverTeslaAccount } from './accounts/profile';
export { getAuthState, isActive, isUserActive, signOutEverywhere, type UserAuthState } from './accounts/session-state';
export { disconnectTesla } from './accounts/disconnect-tesla';
export { getAuthRestoredAtForSite, updateLastChecked, updateUserStatus, setFleetApiBaseUrl } from './accounts/connection-status';
export { getTokens, getTokensForSite, getTokensForSiteMember } from './tesla-grant-queries';
export {
    canAttachFirstTeslaLogin, attachFirstTeslaLogin, upsertOnTeslaAuth,
    type MemberConnectSession, type AttachFirstTeslaLoginResult,
} from './accounts/tesla-login';

export const getById = (userId: string) => lookupAccount('id', userId);
export const getByTeslaEmail = (email: string) => lookupAccount('teslaEmail', email);
export const getByConfirmedEmail = (email: string) => lookupAccount('confirmedEmail', email);
export const getByTeslaSubject = (subject: string) => lookupAccount('teslaSubject', subject);

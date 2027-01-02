export const APNS_ENVIRONMENTS = ['sandbox', 'production'] as const;
export type ApnsEnvironment = typeof APNS_ENVIRONMENTS[number];
export type ActivityDeliveryState = 'pending' | 'current' | 'ended' | 'disabled';
// 8h live Live Activity + up to 4h ended display on the Lock Screen.
export const ACTIVITY_LIFETIME_HOURS = 12;
export const ENDED_HOLD_REGISTRATION_WINDOW_MS = 4 * 60 * 60 * 1000;
// Devices one user may observe a hold from; bounds the rows every reconcile scans.
export const MAX_LIVE_REGISTRATIONS_PER_HOLD = 5;
/** A registration's delivery state, or why the registration was refused. */
export type RegisterResult = ActivityDeliveryState | 'conflict' | 'limit' | 'hold_ended';

export interface ActivityRegistration {
  holdId: number; userId: string; registrationId: string;
  pushToken: string; apnsEnvironment: ApnsEnvironment;
}

export interface RegistrationHold {
  status: string;
  restored_at: Date | null;
  latest: boolean;
}

/** The latest hold stays observable through the Lock Screen display window. */
export function canRegisterActivity(hold: RegistrationHold, now = Date.now()): boolean {
  if (!hold.latest) return false;
  return hold.status === 'active' || (hold.restored_at !== null
    && now - hold.restored_at.getTime() <= ENDED_HOLD_REGISTRATION_WINDOW_MS);
}

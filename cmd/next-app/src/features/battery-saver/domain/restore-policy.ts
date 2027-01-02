import type { BatteryHold } from '@/lib/db-types';

export type RestoreReason = Exclude<BatteryHold['restore_reason'], 'reserve_changed' | null>;

// Both the preflight and the atomic attempt update must enforce the same delay.
export const RESTORE_RETRY_MINUTES = 15;

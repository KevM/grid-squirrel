import { embeddedRules } from '@/lib/embedded-rules';
import artifact from '@/lib/reserve-rules.generated.json';

const rules = embeddedRules<{
  reserveTarget(soc: number): number;
  requiresChoice(soc: number): number;
}>(artifact);

export interface ReservePlan {
  /** The reserve to send if the user makes no explicit choice. */
  target: number;
  /** True only for 85 < SoC < 95, where 80 vs 100 is a real trade-off. */
  ambiguous: boolean;
  /** Present iff ambiguous: the two values to offer the user. */
  options?: [80, 100];
}

/** Core returns -1 for invalid telemetry. Never turn it into a reserve command. */
export function planReserve(soc: number): ReservePlan | null {
  if (typeof soc !== 'number') return null;
  const target = rules.reserveTarget(soc);
  if (target < 0) return null;
  return rules.requiresChoice(soc)
    ? { target, ambiguous: true, options: [80, 100] }
    : { target, ambiguous: false };
}

export function computeTargetReserve(soc: number): number | null {
  return planReserve(soc)?.target ?? null;
}

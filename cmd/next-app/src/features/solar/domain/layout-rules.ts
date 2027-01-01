import { embeddedRules } from '@/lib/embedded-rules';
import artifact from '@/lib/solar-limits.generated.json';

interface LayoutRules {
  systems(value: number): number;
  faces(value: number): number;
  labelLength(value: number): number;
  month(value: number): number;
  year(value: number): number;
  inverter(value: number): number;
  panels(value: number): number;
  watts(value: number): number;
  azimuth(value: number): number;
  tilt(value: number): number;
  source(manual: number, detected: number, high: number, medium: number): number;
  prefers(candidate: number, current: number): number;
  defaultAzimuth(): number;
  defaultTilt(): number;
  capacity(count: number, watts: number): number;
  addingInverter(total: number, rating: number): number;
}

let cachedRules: LayoutRules | undefined;
export function layoutRules(): LayoutRules {
  return cachedRules ??= embeddedRules<LayoutRules>(artifact);
}

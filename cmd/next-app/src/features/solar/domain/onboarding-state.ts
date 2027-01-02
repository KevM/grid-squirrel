import type { OnboardingStatus } from '../contracts/history-onboarding';
import type { SiteSolarLayoutRow } from '../contracts/layout';

export function hasUsableLocation(layout: SiteSolarLayoutRow | null): layout is SiteSolarLayoutRow & {
  latitude: number;
  longitude: number;
} {
  return layout !== null && layout.latitude !== null && layout.longitude !== null;
}

export function isOnboardingActive(status: OnboardingStatus | undefined): boolean {
  return status === 'active' || status === 'running';
}

/** The banner can start history before a location is known. Settings waits for a location.
 * Once started, either surface can advance an active import. */
export function shouldStepOnboardingOnLoad(
  onboarding: { status: OnboardingStatus } | null,
  presentation: { hasManualLayout: boolean; hasLocation: boolean },
  surface: 'banner' | 'settings',
): boolean {
  if (onboarding) return isOnboardingActive(onboarding.status);
  return !presentation.hasManualLayout && (surface === 'banner' || presentation.hasLocation);
}

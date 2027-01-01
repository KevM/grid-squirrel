'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/Button';
import { createOnboardingRefreshNotifier } from '@/lib/onboarding-refresh-notifier';
import { siteSettingsHref } from '@/lib/site-settings';
import type { SiteHistoryOnboardingRow } from '@/features/solar/contracts/history-onboarding';
import { startOnboardingPoll, type SolarSystemResponse } from './onboarding-poller';
import type { SolarSystemPresentation } from '../presentation/solar-system-presentation';

interface SolarOnboardingBannerProps {
  siteId: string;
}

export function shouldStepOnboardingOnLoad(
  onboarding: SiteHistoryOnboardingRow | null,
  presentation: Pick<SolarSystemPresentation, 'hasManualLayout'>,
): boolean {
  if (!onboarding) {
    return !presentation.hasManualLayout;
  }
  return onboarding.status === 'active' || onboarding.status === 'running';
}

/** Steps closer together than this count as one burst of imports. */
const MORE_STEPS_SOON_MS = 5_000;
const REFRESH_INTERVAL_MS = 30_000;

export function SolarOnboardingBanner({ siteId }: SolarOnboardingBannerProps) {
  const router = useRouter();
  const [state, setState] = useState<SolarSystemResponse | null>(null);
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    // Onboarding imports older history that DataSyncer never reports, so refresh
    // the server-rendered views (Bill Outlook, Smart Shift) as it lands.
    const notifier = createOnboardingRefreshNotifier({
      minIntervalMs: REFRESH_INTERVAL_MS,
      now: () => Date.now(),
      refresh: () => router.refresh(),
    });

    let stopPolling: (() => void) | undefined;
    const init = async () => {
      try {
        const res = await fetch(`/api/site/${siteId}/solar-system`, {
          credentials: 'include',
        });
        if (!res.ok || cancelled) return;
        const json = (await res.json()) as SolarSystemResponse;
        if (cancelled) return;
        setState(json);
        notifier.observe(json.onboarding, { moreStepsSoon: true });
        if (shouldStepOnboardingOnLoad(json.onboarding, json.presentation)) {
          stopPolling = startOnboardingPoll({
            siteId,
            surface: 'banner',
            onStep(snapshot, delay) {
              setState(snapshot);
              notifier.observe(snapshot.onboarding, {
                moreStepsSoon: delay !== null && delay < MORE_STEPS_SOON_MS,
              });
            },
          });
        }
      } catch {
        // Ignore transient initial fetch failure
      }
    };

    void init();

    return () => {
      cancelled = true;
      stopPolling?.();
    };
  }, [siteId, router]);

  if (dismissed || !state?.presentation.showsBanner) {
    return null;
  }

  const { presentation } = state;

  const handleAcknowledge = () => {
    setDismissed(true);
    void fetch(`/api/site/${siteId}/solar-system?ackReveal=1`, {
      credentials: 'include',
    }).catch(() => undefined);
  };

  const settingsHref = siteSettingsHref(siteId, 'solar-system');

  if (presentation.bannerMode === 'found') {
    return (
      <div className="mb-4 rounded-lg border border-amber-200 dark:border-amber-900/60 bg-amber-50/70 dark:bg-amber-950/30 px-4 py-3 flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-sm font-medium text-gray-900 dark:text-white">
            {presentation.bannerTitle}
          </p>
          {presentation.bannerDetailText && (
            <p className="text-xs text-gray-600 dark:text-gray-300">
              {presentation.bannerDetailText}
            </p>
          )}
        </div>
        <div className="flex items-center gap-2">
          <Link tabIndex={0} href={settingsHref} onClick={handleAcknowledge}>
            <Button renderAs="span" variant="outline" size="sm">View System</Button>
          </Link>
          <Button type="button" variant="outline" size="sm" onClick={handleAcknowledge}>
            Dismiss
          </Button>
        </div>
      </div>
    );
  }

  if (presentation.bannerMode === 'needsLocation') {
    return (
      <div className="mb-4 rounded-lg border border-gray-200 dark:border-slate-800 bg-gray-50 dark:bg-slate-900/60 px-4 py-3 flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-gray-800 dark:text-gray-200">
          Add your location to find your solar system
        </p>
        <Link tabIndex={0} href={settingsHref}>
          <Button renderAs="span" variant="outline" size="sm">Add Location</Button>
        </Link>
      </div>
    );
  }

  return (
    <div className="mb-4 rounded-lg border border-gray-200 dark:border-slate-800 bg-gray-50 dark:bg-slate-900/60 px-4 py-3 flex flex-wrap items-center justify-between gap-3">
      <div>
        <p className="text-sm font-medium text-gray-900 dark:text-white">
          Finding your solar system
        </p>
        {presentation.statusLine && (
          <p className="text-xs text-gray-600 dark:text-gray-300">
            {presentation.statusLine}
          </p>
        )}
      </div>
      <Link tabIndex={0} href={settingsHref}>
        <Button renderAs="span" variant="outline" size="sm">Details</Button>
      </Link>
    </div>
  );
}

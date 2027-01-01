'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { startOnboardingPoll, type SolarSystemResponse } from './onboarding-poller';
import { siteSettingsHref } from '@/lib/site-settings';
import {
  formatDaysCount,
  SolarSystemCompass,
} from '../presentation/solar-system-presentation';
import { HomeLocationPicker } from './HomeLocationPicker';
import { ManualSolarLayoutDialog } from './ManualSolarLayoutDialog';
import { SolarDayStrip } from './SolarDayStrip';

interface SolarSystemCardProps {
  siteId: string;
}

export function SolarSystemCard({ siteId }: SolarSystemCardProps) {
  const [data, setData] = useState<SolarSystemResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [restarting, setRestarting] = useState(false);
  const [clearingManual, setClearingManual] = useState(false);
  const [savingLocation, setSavingLocation] = useState(false);
  // Each write returns the entire card. Keep writes from racing each other.
  const editing = savingLocation || restarting || clearingManual;
  const [dialogOpen, setDialogOpen] = useState(false);
  // A history step includes the whole layout as it was read during that step.
  // A successful edit supersedes every step already in flight.
  const editRevision = useRef(0);
  const applyEdit = (updated: unknown) => {
    editRevision.current += 1;
    setData(updated as SolarSystemResponse);
  };

  useEffect(() => {
    let active = true;
    const load = async () => {
      try {
        const res = await fetch(`/api/site/${siteId}/solar-system?ackReveal=1`, {
          credentials: 'include',
        });
        if (!res.ok || !active) return;
        const json = (await res.json()) as SolarSystemResponse;
        if (active) setData(json);
      } finally {
        if (active) setLoading(false);
      }
    };
    void load();
    return () => {
      active = false;
    };
  }, [siteId]);

  const onboardingStatus = data?.onboarding?.status ?? null;
  const shouldStep =
    onboardingStatus === 'active' ||
    onboardingStatus === 'running' ||
    (data !== null &&
      data.onboarding === null &&
      data.presentation.hasLocation &&
      !data.presentation.hasManualLayout);

  // Drive foreground /step progress directly while this settings page is open and onboarding is active.
  useEffect(() => {
    if (!shouldStep) return;
    return startOnboardingPoll({
      siteId,
      surface: 'settings',
      revision: () => editRevision.current,
      onStep: snapshot => setData(snapshot),
    });
  }, [siteId, shouldStep]);

  const handleRestart = async () => {
    setRestarting(true);
    try {
      const res = await fetch(`/api/site/${siteId}/onboarding/restart`, {
        method: 'POST',
        credentials: 'include',
      });
      if (res.ok) {
        const json = (await res.json()) as SolarSystemResponse;
        applyEdit(json);
      }
    } finally {
      setRestarting(false);
    }
  };

  const handleClearManual = async () => {
    setClearingManual(true);
    try {
      const res = await fetch(`/api/site/${siteId}/solar-layout/manual`, {
        method: 'DELETE',
        credentials: 'include',
      });
      if (res.ok) {
        const json = (await res.json()) as SolarSystemResponse;
        applyEdit(json);
      }
    } finally {
      setClearingManual(false);
    }
  };

  const presentation = data?.presentation ?? null;
  const solarLayout = data?.solarLayout ?? null;
  const effective = presentation?.effectiveLayout ?? null;
  const progressPct =
    presentation && presentation.checkedDays > 0
      ? Math.min(100, Math.round((presentation.checkedDays / 365) * 100))
      : 0;

  return (
    <Card id="solar-system">
      <CardHeader
        action={
          presentation ? (
            <span className="inline-flex items-center rounded-full bg-gray-100 dark:bg-slate-800 px-2.5 py-0.5 text-xs font-medium text-gray-800 dark:text-gray-200">
              {presentation.rowValue}
            </span>
          ) : null
        }
      >
        <CardTitle>Solar System</CardTitle>
        <CardDescription>
          Detects panel size, direction, and tilt from your solar history.
        </CardDescription>
      </CardHeader>

      <CardContent className="space-y-6">
        {loading && !presentation ? (
          <p className="text-sm text-gray-500 dark:text-gray-400">Loading solar system status…</p>
        ) : presentation ? (
          <>
            <div className="space-y-3">
              {presentation.statusLine && (
                <p className="text-sm text-gray-700 dark:text-gray-300">{presentation.statusLine}</p>
              )}

              {presentation.action === 'reconnectTesla' && (
                <div>
                  <Link
                    tabIndex={0}
                    href={`/login?callback=${encodeURIComponent(siteSettingsHref(siteId, 'solar-system'))}`}
                    prefetch={false}
                  >
                    <Button renderAs="span" variant="outline" size="sm">Reconnect Tesla</Button>
                  </Link>
                </div>
              )}

              {/* Always-visible loaded history summary */}
              <div className="rounded-lg border border-gray-200 dark:border-slate-800 bg-gray-50/70 dark:bg-slate-900/50 p-3.5 space-y-2.5">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <p className="text-sm font-medium text-gray-900 dark:text-white tabular-nums">
                    {presentation.downloadedDays > 0
                      ? `${formatDaysCount(presentation.downloadedDays)} of history loaded`
                      : 'No energy history loaded yet'}
                  </p>
                  {presentation.historyRangeText ? (
                    <span className="text-xs text-gray-500 dark:text-gray-400 tabular-nums">
                      {presentation.historyRangeText}
                    </span>
                  ) : null}
                </div>

                {presentation.isOnboardingActive ? (
                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-xs text-gray-600 dark:text-gray-300">
                      <span className="inline-flex items-center gap-1.5">
                        <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-blue-600 motion-reduce:animate-none dark:bg-blue-400" />
                        Loading history…
                      </span>
                      <span className="tabular-nums">
                        {formatDaysCount(presentation.checkedDays)} checked
                      </span>
                    </div>
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-gray-200 dark:bg-slate-800">
                      <div
                        className="h-full rounded-full bg-blue-600 transition-all duration-300 dark:bg-blue-500"
                        style={{ width: `${Math.max(4, progressPct)}%` }}
                      />
                    </div>
                  </div>
                ) : null}

                <SolarDayStrip
                  days={presentation.days}
                  countsText={
                    presentation.producingDays > 0
                      ? `${formatDaysCount(presentation.producingDays)} of solar checked · ${presentation.clearDays.toLocaleString('en-US')} clear`
                      : ''
                  }
                />

                {solarLayout?.result ? (
                  <p className="text-xs text-gray-500 dark:text-gray-400 tabular-nums">
                    Based on {formatDaysCount(solarLayout.result.historyDays)} of solar production (
                    {solarLayout.result.clearDays.toLocaleString('en-US')} clear)
                    {solarLayout.result.firstDay && solarLayout.result.lastDay
                      ? ` · ${solarLayout.result.firstDay} to ${solarLayout.result.lastDay}`
                      : ''}
                    .
                  </p>
                ) : !presentation.isOnboardingActive ? (
                  <p className="text-xs text-gray-500 dark:text-gray-400">
                    We look for your panels once 60 days are checked and at least 42 of them have solar production.
                  </p>
                ) : null}
              </div>

              {effective && (
                <div className="rounded-lg border border-gray-200 dark:border-slate-800 p-4 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-sm font-medium text-gray-900 dark:text-white">
                      {effective.totalDcKwp.toFixed(1)} kW total
                      {effective.isManual
                        ? ' · Entered by you'
                        : ` · ${effective.confidence} confidence`}
                    </p>
                  </div>
                  <ul className="space-y-1 text-xs text-gray-600 dark:text-gray-300">
                    {effective.planes.map((plane, idx) => (
                      <li key={idx}>
                        {plane.label ? `${plane.label} · ` : ''}
                        {plane.dcKwp.toFixed(1)} kW · {SolarSystemCompass.abbreviation(plane.azimuth)} ({Math.round(plane.azimuth)}°) · {Number(plane.tilt.toFixed(1))}° tilt
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              <div className="flex flex-wrap gap-2">
                {presentation.hasLocation &&
                  !presentation.hasManualLayout &&
                  !presentation.hasUsableLayout &&
                  !presentation.isOnboardingActive && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={editing}
                      onClick={handleRestart}
                    >
                      {restarting ? 'Checking…' : 'Check History Again'}
                    </Button>
                  )}
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={editing}
                  onClick={() => setDialogOpen(true)}
                >
                  {presentation.hasManualLayout ? 'Edit' : 'Enter System Manually'}
                </Button>
                {presentation.hasManualLayout && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={editing}
                    onClick={handleClearManual}
                  >
                    Clear Custom System
                  </Button>
                )}
              </div>
            </div>

            <div className="border-t border-gray-200 dark:border-slate-800 pt-4">
              <HomeLocationPicker
                siteId={siteId}
                disabled={editing}
                onSavingChange={setSavingLocation}
                latitude={solarLayout?.latitude ?? null}
                longitude={solarLayout?.longitude ?? null}
                locationSource={solarLayout?.locationSource ?? null}
                onSaved={applyEdit}
              />
            </div>

            <ManualSolarLayoutDialog
              siteId={siteId}
              open={dialogOpen}
              initialManual={solarLayout?.manualLayout ?? null}
              detectedResult={solarLayout?.result ?? null}
              onClose={() => setDialogOpen(false)}
              onSaved={applyEdit}
            />
          </>
        ) : null}
      </CardContent>
    </Card>
  );
}

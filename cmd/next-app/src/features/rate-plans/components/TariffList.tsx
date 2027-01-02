'use client';

import { RatePlanPeriods } from './RatePlanPeriods';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { SiteTariffsTimelineResponse, TariffSelectionCommitResponse, TariffSelectionRequest } from '@/features/rate-plans/contracts/tariff-contract';
import { createRatePlanClient, type RatePlanClient } from './rate-plan-client';
import { dateBounds, formatCalendarDate } from '@/features/rate-plans/domain/rate-plan-dates';
import {
  TESLA_SYNC_POST_APPLY_PROMPT,
  TESLA_SYNC_SEPARATE_NOTE,
  TESLA_SYNC_TITLE,
  lastTeslaSyncLabel,
  teslaDivergenceCopy,
  offersTeslaSyncAfterApplying,
} from '@/features/rate-plans/presentation/rate-plan-presentation';
import { Card, CardHeader, CardTitle, CardContent } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { AiRatePlanHandoffModal } from './AiRatePlanHandoffModal';
import { RatePlanChangeDialog, type RatePlanEditorIntent } from './RatePlanChangeDialog';
import { TeslaSyncDialog } from './TeslaSyncDialog';

interface TariffListProps {
  timeline: SiteTariffsTimelineResponse | null;
  onRefresh: () => Promise<void>;
  refreshLoading: boolean;
  refreshStatus: { type: 'success' | 'error'; message: string } | null;
  onRetryReattribution?: () => Promise<void>;
  retryLoading?: boolean;
  onTimelineUpdated?: (next: SiteTariffsTimelineResponse) => void;
  /** Injected in tests; defaults to the site's rate plan routes. */
  client?: RatePlanClient;
  /** Today's date source; injected in tests. */
  now?: Date;
}

export function TariffList({
  timeline,
  onRefresh,
  refreshLoading,
  refreshStatus,
  onRetryReattribution,
  retryLoading = false,
  onTimelineUpdated,
  client: injectedClient,
  now,
}: TariffListProps) {
  const [aiModalOpen, setAiModalOpen] = useState(false);
  const [editor, setEditor] = useState<RatePlanEditorIntent | null>(null);
  const [teslaSyncOpen, setTeslaSyncOpen] = useState(false);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const [offerTeslaSync, setOfferTeslaSync] = useState(false);
  const siteId = timeline?.siteId ?? '';
  const client = useMemo(() => injectedClient ?? createRatePlanClient(siteId), [injectedClient, siteId]);
  const currency = timeline?.currency || 'USD';
  const reattribution = timeline?.reattribution ?? null;
  const differsFromManual = timeline?.teslaSync.differsFromActiveManual ?? false;
  const today = timeline ? dateBounds(timeline.timezone, now).today : '';
  const updateTimeline = (next: SiteTariffsTimelineResponse) => onTimelineUpdated?.(next);

  // A send Tesla hadn't confirmed: check Tesla once, quietly, so the answer shows without a manual check.
  const pulledForUnconfirmed = useRef(false);
  useEffect(() => {
    if (pulledForUnconfirmed.current || timeline?.teslaSync.lastSync?.status !== 'unconfirmed') return;
    pulledForUnconfirmed.current = true;
    void client.refreshFromTesla().then(result => {
      if (result.ok && result.data.timeline) onTimelineUpdated?.(result.data.timeline);
    });
  }, [client, timeline?.teslaSync.lastSync?.status, onTimelineUpdated]);

  const applied = (response: TariffSelectionCommitResponse, request: TariffSelectionRequest) => {
    setEditor(null);
    updateTimeline(response.timeline);
    const range = response.reattributionRange;
    const what = request.scope === 'actual' ? 'Your rate plan' : 'Your fixed comparison plan';
    setSavedNotice(
      response.unchanged
        ? `${what} already matched. Nothing changed.`
        : range
          ? `${what} was saved. Bills and savings estimates from ${formatCalendarDate(range.fromDate)} are being recalculated.`
          : `${what} was saved.`
    );
    setOfferTeslaSync(!response.unchanged && offersTeslaSyncAfterApplying(request, response.timeline, today));
  };

  const openEditor = (intent: RatePlanEditorIntent) => {
    setSavedNotice(null);
    setEditor(intent);
  };

  const openTeslaSync = () => {
    setOfferTeslaSync(false);
    setTeslaSyncOpen(true);
  };

  const headerActions = (
    <div className="flex flex-wrap items-center gap-2">
      {timeline && (
        <Button variant="outline" size="sm" onClick={() => setAiModalOpen(true)} className="shrink-0">
          Check with Your AI Assistant
        </Button>
      )}
      <Button onClick={onRefresh} disabled={refreshLoading} size="sm" className="gap-2 shrink-0">
        {refreshLoading ? (
          <>
            <span aria-hidden="true" className="inline-block animate-spin">⟳</span>
            Checking…
          </>
        ) : (
          'Check Tesla'
        )}
      </Button>
    </div>
  );

  const lastSync = timeline ? lastTeslaSyncLabel(timeline.teslaSync.lastSync) : null;

  const headerIntro = (
    <div className="space-y-3 pb-4 mb-4 border-b border-gray-100 dark:border-slate-800">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <p className="text-sm text-gray-600 dark:text-gray-300">
          Rates come from your Powerwall settings in the Tesla app, public utility rates, or plans you enter. {TESLA_SYNC_SEPARATE_NOTE}
        </p>
        {refreshStatus && (
          <div
            role={refreshStatus.type === 'error' ? 'alert' : 'status'}
            className={`p-2 rounded text-xs shrink-0 ${
              refreshStatus.type === 'success'
                ? 'bg-green-50 dark:bg-green-900/20 text-green-800 dark:text-green-200'
                : 'bg-red-50 dark:bg-red-900/20 text-red-800 dark:text-red-200'
            }`}
          >
            {refreshStatus.message}
          </div>
        )}
      </div>

      {savedNotice && (
        <p role="status" className="rounded-lg border border-green-200 dark:border-green-800 bg-green-50/70 dark:bg-green-900/20 px-3 py-2 text-xs text-green-900 dark:text-green-200">
          {savedNotice}
        </p>
      )}

      {offerTeslaSync && (
        <div className="flex flex-col gap-2 rounded-lg border border-blue-200 dark:border-blue-800 bg-blue-50/70 dark:bg-blue-900/20 px-3 py-2 text-xs text-blue-900 dark:text-blue-200 sm:flex-row sm:items-center sm:justify-between">
          <span className="font-medium">{TESLA_SYNC_POST_APPLY_PROMPT}</span>
          <div className="flex gap-2">
            <Button size="sm" onClick={openTeslaSync}>{TESLA_SYNC_TITLE}</Button>
            <Button size="sm" variant="outline" onClick={() => setOfferTeslaSync(false)}>Not Now</Button>
          </div>
        </div>
      )}

      {reattribution && (reattribution.status === 'pending' || reattribution.status === 'running') && (
        <div role="status" className="rounded-lg border border-blue-200 dark:border-blue-800 bg-blue-50/70 dark:bg-blue-900/20 px-3 py-2 text-xs text-blue-900 dark:text-blue-200">
          Updating historical rates · {reattribution.processedDays} of {reattribution.totalDays} days
        </div>
      )}

      {reattribution && reattribution.status === 'failed' && (
        <div className="flex items-center justify-between gap-3 rounded-lg border border-red-200 dark:border-red-800 bg-red-50/80 dark:bg-red-900/20 px-3 py-2 text-xs text-red-900 dark:text-red-200">
          <span>Could not finish updating history. Retry to recalculate affected days.</span>
          {onRetryReattribution && (
            <Button size="sm" variant="outline" disabled={retryLoading} onClick={onRetryReattribution}>
              {retryLoading ? 'Retrying...' : 'Retry'}
            </Button>
          )}
        </div>
      )}

      {differsFromManual && timeline && (() => {
        const copy = teslaDivergenceCopy(timeline.teslaSync);
        return (
          <div className="flex flex-col gap-2 rounded-lg border border-amber-200 dark:border-amber-800 bg-amber-50/70 dark:bg-amber-900/20 px-3 py-2 text-xs text-amber-900 dark:text-amber-200 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <p className="font-medium">{copy.title}</p>
              <p>{copy.detail} Your custom plan stays active.</p>
              {lastSync && <p>{lastSync}</p>}
            </div>
            {timeline.teslaSync.syncAvailable && (
              <Button size="sm" onClick={openTeslaSync} className="shrink-0">
                {TESLA_SYNC_TITLE}
              </Button>
            )}
          </div>
        );
      })()}
      {!differsFromManual && lastSync && timeline?.teslaSync.lastSync?.status !== 'confirmed' && (
        <p className="text-xs text-gray-700 dark:text-gray-300">{lastSync}</p>
      )}
    </div>
  );

  return (
    <>
      <Card>
        <CardHeader action={headerActions}>
          <CardTitle>Rate Plans</CardTitle>
        </CardHeader>
        <CardContent className="space-y-6">
          {headerIntro}
          <RatePlanPeriods timeline={timeline} today={today} currency={currency} openEditor={openEditor} />
        </CardContent>
      </Card>
      {timeline && (
        <AiRatePlanHandoffModal
          client={client}
          timeline={timeline}
          isOpen={aiModalOpen}
          onClose={() => setAiModalOpen(false)}
          onApplied={updateTimeline}
        />
      )}
      {timeline && editor && (
        <RatePlanChangeDialog
          timeline={timeline}
          intent={editor}
          client={client}
          now={now}
          onClose={() => setEditor(null)}
          onApplied={applied}
          onTimelineUpdated={updateTimeline}
        />
      )}
      {timeline && teslaSyncOpen && (
        <TeslaSyncDialog client={client} currency={currency} onClose={() => setTeslaSyncOpen(false)} onTimeline={updateTimeline} />
      )}
    </>
  );
}

'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/Alert';
import { Button } from '@/components/ui/Button';
import { SectionCard } from '@/components/ui/SectionCard';
import { rememberSmartShiftJob } from '@/features/smart-shift/domain/job-pick';
import { siteSettingsHref } from '@/lib/site-settings';
import type { CreateJobInput, UpdateJobInput } from '@/features/load-planning/domain/jobs';
import { buildSmartShiftPresentation } from '@/features/smart-shift/presentation/build-presentation';
import { SMART_SHIFT_COPY, type SmartShiftChoiceID, type SmartShiftScreenPresentation } from '@/features/smart-shift/presentation/presentation-model';
import type { EvCalendarForecastDTO } from '@/features/ev-calendar/contracts/forecast';
import type { SmartShiftViewModel } from '../view-model';
import { EvCalendarForecastCard } from '@/features/ev-calendar/components/EvCalendarForecastCard';
import { JobSelectorBar } from './JobSelectorBar';
import { ManageJobsDialog } from './ManageJobsDialog';
import { SmartShiftBankChart } from './SmartShiftBankChart';
import { SmartShiftDetailsPanel } from './SmartShiftDetailsPanel';
import { SmartShiftVerdictCard } from './SmartShiftVerdictCard';
import { useSmartShiftRevalidation } from './use-smart-shift-revalidation';

interface SmartShiftViewProps {
    siteId: string;
    initialModel: SmartShiftViewModel | null;
    initialPresentation: SmartShiftScreenPresentation | null;
    initialEvForecast?: EvCalendarForecastDTO | null;
}

const CAR_EDIT_DEBOUNCE_MS = 220;

export function reconcileRefreshedSmartShift(params: {
    nextModel: SmartShiftViewModel | null;
    nextPresentation: SmartShiftScreenPresentation | null;
    currentSelectedJobId: string | null;
    currentChoice: SmartShiftChoiceID;
    previousModelState: SmartShiftViewModel['state'] | null;
}): {
    model: SmartShiftViewModel | null;
    presentation: SmartShiftScreenPresentation | null;
    selectedJobId: string | null;
    selectedChoice: SmartShiftChoiceID;
} {
    const { nextModel, nextPresentation, currentSelectedJobId, currentChoice, previousModelState } = params;
    const preservedJobId =
        currentSelectedJobId && nextModel?.jobs.some(j => j.id === currentSelectedJobId)
            ? currentSelectedJobId
            : (nextModel?.selectedJobId ?? nextModel?.jobs[0]?.id ?? null);

    const presentation =
        nextModel && preservedJobId
            ? buildSmartShiftPresentation(nextModel, { jobId: preservedJobId })
            : nextPresentation;

    let selectedChoice = currentChoice;
    if (presentation?.kind === 'verdict') {
        if (presentation.verdict.isNow) {
            selectedChoice = 'now';
        } else if (previousModelState !== 'ready') {
            selectedChoice = 'recommended';
        }
    }

    return {
        model: nextModel,
        presentation,
        selectedJobId: preservedJobId,
        selectedChoice,
    };
}

/**
 * Which job (and presentation) to show after a server update for `requestedJobId`.
 * The user may have selected another job while the request was in flight (the
 * selector stays enabled during a car edit); that newer selection wins when the
 * job still exists, with its presentation rebuilt from the fresh model.
 */
export function resolveServerUpdate(
    nextModel: SmartShiftViewModel,
    nextPresentation: SmartShiftScreenPresentation,
    requestedJobId: string | null | undefined,
    currentSelectedJobId: string | null,
): { selectedJobId: string | null; presentation: SmartShiftScreenPresentation } {
    const exists = (jobId: string | null) => Boolean(jobId && nextModel.jobs.some(j => j.id === jobId));
    if (requestedJobId && currentSelectedJobId && currentSelectedJobId !== requestedJobId && exists(currentSelectedJobId)) {
        return {
            selectedJobId: currentSelectedJobId,
            presentation: buildSmartShiftPresentation(nextModel, { jobId: currentSelectedJobId }),
        };
    }
    // No request, or the requested job is gone (deleted): follow the server's own pick.
    if (!requestedJobId || !exists(requestedJobId)) {
        return {
            selectedJobId: nextModel.selectedJobId ?? nextModel.jobs[0]?.id ?? null,
            presentation: nextPresentation,
        };
    }
    return { selectedJobId: requestedJobId, presentation: nextPresentation };
}

export function SmartShiftView({
    siteId,
    initialModel,
    initialPresentation,
    initialEvForecast = null,
}: SmartShiftViewProps) {
    const [syncedInitial, setSyncedInitial] = useState({
        model: initialModel,
        presentation: initialPresentation,
        evForecast: initialEvForecast,
    });
    const [model, setModel] = useState<SmartShiftViewModel | null>(initialModel);
    const [presentation, setPresentation] = useState<SmartShiftScreenPresentation | null>(
        initialPresentation,
    );
    const [evForecast, setEvForecast] = useState<EvCalendarForecastDTO | null>(initialEvForecast);
    const [selectedJobId, setSelectedJobId] = useState<string | null>(
        initialModel?.selectedJobId ?? initialModel?.jobs[0]?.id ?? null,
    );
    const [selectedChoice, setSelectedChoice] = useState<SmartShiftChoiceID>('recommended');

    if (
        initialModel !== syncedInitial.model ||
        initialPresentation !== syncedInitial.presentation ||
        initialEvForecast !== syncedInitial.evForecast
    ) {
        const reconciled = reconcileRefreshedSmartShift({
            nextModel: initialModel,
            nextPresentation: initialPresentation,
            currentSelectedJobId: selectedJobId,
            currentChoice: selectedChoice,
            previousModelState: model?.state ?? null,
        });
        setSyncedInitial({
            model: initialModel,
            presentation: initialPresentation,
            evForecast: initialEvForecast,
        });
        setModel(reconciled.model);
        setPresentation(reconciled.presentation);
        setSelectedJobId(reconciled.selectedJobId);
        setSelectedChoice(reconciled.selectedChoice);
        setEvForecast(initialEvForecast);
    }
    const [tappedPeriodKey, setTappedPeriodKey] = useState<string | null>(null);
    const [manageOpen, setManageOpen] = useState<boolean | string>(false);
    const [confirmingCharge, setConfirmingCharge] = useState(false);
    const [isUpdating, setIsUpdating] = useState(false);
    const [hasPendingCarEdit, setHasPendingCarEdit] = useState(false);
    const [errorMessage, setErrorMessage] = useState<string | null>(null);

    const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const pendingQuickEditRef = useRef<{ jobId: string; patch: { current?: number; target?: number } } | null>(null);
    const activeAbortRef = useRef<AbortController | null>(null);
    const pricingVersion = useRef(0);
    const requestSeqRef = useRef(0);
    // Monotonic guard so a background syncPending refetch never overwrites a newer user update.
    const evForecastVersionRef = useRef(0);
    // Each rendered card captures its generation. A retry can restore fresh distances
    // before a write from a previous card returns, so the stale flag alone is insufficient.
    const retryGenerationRef = useRef(0);
    const [retryGeneration, setRetryGeneration] = useState(0);
    // An action can finish in the same render batch as the read that invalidated distances.
    const staleDistances = useRef(Boolean(initialEvForecast?.hasStaleTripEstimates));
    useEffect(() => {
        evForecastVersionRef.current += 1;
        staleDistances.current = Boolean(initialEvForecast?.hasStaleTripEstimates);
    }, [initialEvForecast, initialModel, initialPresentation]);
    // Read by async server updates, which must not act on the selection their closure captured.
    const selectedJobIdRef = useRef(selectedJobId);
    useEffect(() => {
        selectedJobIdRef.current = selectedJobId;
    }, [selectedJobId]);

    useEffect(() => {
        return () => {
            if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
            pendingQuickEditRef.current = null;
            activeAbortRef.current?.abort();
        };
    }, []);

    const applyServerUpdate = (
        nextModel: SmartShiftViewModel,
        nextPresentation: SmartShiftScreenPresentation,
        jobIdOverride?: string | null,
    ) => {
        const resolved = resolveServerUpdate(nextModel, nextPresentation, jobIdOverride, selectedJobIdRef.current);
        setModel(nextModel);
        setPresentation(resolved.presentation);
        setSelectedJobId(resolved.selectedJobId);
        selectedJobIdRef.current = resolved.selectedJobId;
        if (resolved.presentation.kind === 'verdict' && resolved.presentation.verdict.isNow) {
            setSelectedChoice('now');
        }
    };

    useSmartShiftRevalidation({
        siteId,
        model,
        selectedJobId,
        isBusy: confirmingCharge || isUpdating || hasPendingCarEdit,
        onModel: applyServerUpdate,
    });

    const refreshEvForecast = async (syncIfStale = false): Promise<'idle' | 'failed' | 'stale'> => {
        if (evForecast === null && initialEvForecast === null) return 'failed';
        const version = ++evForecastVersionRef.current;
        const path = `/api/site/${encodeURIComponent(siteId)}/ev-calendar/forecast`;
        try {
            const res = await fetch(syncIfStale ? path : `${path}?sync=0`, { cache: 'no-store' });
            if (!res.ok || evForecastVersionRef.current !== version) return 'failed';
            const { forecast } = (await res.json()) as { forecast: EvCalendarForecastDTO };
            if (evForecastVersionRef.current !== version || forecast?.siteId !== siteId) return 'failed';
            staleDistances.current = Boolean(forecast.hasStaleTripEstimates);
            setEvForecast(forecast);
            return staleDistances.current ? 'stale' : 'idle';
        } catch {
            return 'failed';
        }
    };

    // When SSR served a cached EV forecast while a stale calendar sync was deferred,
    // fetch the synced forecast in the background so charge recommendations update in place.
    const pendingEvSync = Boolean(evForecast?.syncPending);
    const evForecastGeneratedAt = evForecast?.generatedAt ?? null;
    useEffect(() => {
        if (!pendingEvSync) return undefined;
        const controller = new AbortController();
        const version = evForecastVersionRef.current;
        void fetch(`/api/site/${encodeURIComponent(siteId)}/ev-calendar/forecast`, {
            cache: 'no-store',
            signal: controller.signal,
        })
            .then(async res => {
                if (!res.ok || controller.signal.aborted) return;
                const data = (await res.json()) as { forecast?: EvCalendarForecastDTO };
                if (controller.signal.aborted || evForecastVersionRef.current !== version || !data.forecast) return;
                staleDistances.current = Boolean(data.forecast?.hasStaleTripEstimates);
                setEvForecast(data.forecast);
            })
            .catch(() => {
                // Keep the cached forecast on transient refresh failure.
            });
        return () => controller.abort();
    }, [siteId, pendingEvSync, evForecastGeneratedAt]);

    const refreshSmartShift = async (jobIdOverride?: string | null, refreshForecast = true) => {
        const version = ++pricingVersion.current;
        const query = jobIdOverride ? `?jobId=${encodeURIComponent(jobIdOverride)}` : '';
        const res = await fetch(`/api/site/${encodeURIComponent(siteId)}/smart-shift${query}`, {
            cache: 'no-store',
        });
        if (!res.ok) {
            throw new Error('Could not refresh Smart Shift.');
        }
        const data = (await res.json()) as {
            model: SmartShiftViewModel;
            presentation: SmartShiftScreenPresentation;
        };
        if (version !== pricingVersion.current) return;
        applyServerUpdate(data.model, data.presentation, jobIdOverride);
        if (refreshForecast) void refreshEvForecast();
    };

    const handleSelectJob = (jobId: string) => {
        setSelectedJobId(jobId);
        selectedJobIdRef.current = jobId;
        rememberSmartShiftJob(siteId, jobId);
        setTappedPeriodKey(null);
        setErrorMessage(null);
        const hasCachedEvaluation = Boolean(model?.evaluations.some(e => e.profileId === jobId));
        if (model) {
            const nextPresentation = buildSmartShiftPresentation(model, { jobId });
            setPresentation(nextPresentation);
            if (nextPresentation.kind === 'verdict') {
                setSelectedChoice(nextPresentation.verdict.isNow ? 'now' : 'recommended');
            }
        }
        if (hasCachedEvaluation) return;
        void (async () => {
            try {
                setIsUpdating(true);
                await refreshSmartShift(jobId);
            } catch {
                // Local presentation already updated from cached evaluations.
            } finally {
                setIsUpdating(false);
            }
        })();
    };

    const handleQuickEditCar = (jobId: string, patch: { current?: number; target?: number }) => {
        setErrorMessage(null);
        setIsUpdating(true);
        pricingVersion.current += 1;
        setHasPendingCarEdit(true);

        const mergedPatch = pendingQuickEditRef.current?.jobId === jobId
            ? { ...pendingQuickEditRef.current.patch, ...patch }
            : { ...patch };
        pendingQuickEditRef.current = { jobId, patch: mergedPatch };

        if (debounceTimerRef.current) {
            clearTimeout(debounceTimerRef.current);
        }

        const seq = ++requestSeqRef.current;
        debounceTimerRef.current = setTimeout(() => {
            debounceTimerRef.current = null;
            const patchToSend = pendingQuickEditRef.current?.patch ?? mergedPatch;
            pendingQuickEditRef.current = null;
            activeAbortRef.current?.abort();
            const controller = new AbortController();
            activeAbortRef.current = controller;

            void (async () => {
                try {
                    const res = await fetch(
                        `/api/site/${encodeURIComponent(siteId)}/jobs/${encodeURIComponent(jobId)}?includeSmartShift=1`,
                        {
                            method: 'PATCH',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ quickEditCarCharge: patchToSend }),
                            signal: controller.signal,
                        },
                    );
                    if (!res.ok) {
                        const payload = (await res.json().catch(() => ({}))) as { error?: string };
                        throw new Error(payload.error || 'Could not update car charge.');
                    }
                    const data = (await res.json()) as {
                        model?: SmartShiftViewModel;
                        presentation?: SmartShiftScreenPresentation;
                    };
                    if (seq !== requestSeqRef.current) return;
                    if (data.model && data.presentation) {
                        applyServerUpdate(data.model, data.presentation, jobId);
                        void refreshEvForecast();
                    } else {
                        await refreshSmartShift(jobId);
                    }
                } catch (err) {
                    if (err instanceof DOMException && err.name === 'AbortError') return;
                    if (seq !== requestSeqRef.current) return;
                    setErrorMessage(err instanceof Error ? err.message : 'Could not update car charge.');
                } finally {
                    if (seq === requestSeqRef.current) {
                        setHasPendingCarEdit(false);
                        setIsUpdating(false);
                    }
                }
            })();
        }, CAR_EDIT_DEBOUNCE_MS);
    };

    const mutateJson = async (url: string, method: 'POST' | 'PATCH' | 'DELETE', body?: unknown) => {
        pricingVersion.current += 1;
        setIsUpdating(true);
        try {
            const res = await fetch(url, {
                method,
                ...(body !== undefined
                    ? {
                          headers: { 'Content-Type': 'application/json' },
                          body: JSON.stringify(body),
                      }
                    : {}),
            });
            if (!res.ok) {
                const payload = (await res.json().catch(() => ({}))) as { error?: string };
                throw new Error(payload.error || 'Request failed.');
            }
            // Ask for the job on screen so the server's cookie or first-job fallback can't move it.
            await refreshSmartShift(selectedJobIdRef.current);
        } finally {
            setIsUpdating(false);
        }
    };

    const handleCreateJob = async (input: CreateJobInput) => {
        await mutateJson(`/api/site/${encodeURIComponent(siteId)}/jobs`, 'POST', input);
    };

    const handleUpdateJob = async (jobId: string, patch: UpdateJobInput) => {
        await mutateJson(
            `/api/site/${encodeURIComponent(siteId)}/jobs/${encodeURIComponent(jobId)}`,
            'PATCH',
            patch,
        );
    };

    const handleDeleteJob = async (jobId: string) => {
        await mutateJson(
            `/api/site/${encodeURIComponent(siteId)}/jobs/${encodeURIComponent(jobId)}`,
            'DELETE',
        );
    };

    const handleDuplicateJob = async (jobId: string) => {
        await mutateJson(`/api/site/${encodeURIComponent(siteId)}/jobs`, 'POST', {
            duplicateFromId: jobId,
        });
    };

    const handleReorderJobs = async (orderedIds: string[]) => {
        await mutateJson(`/api/site/${encodeURIComponent(siteId)}/jobs`, 'PATCH', {
            orderedIds,
        });
    };

    if (!model || !presentation) {
        return (
            <Alert>
                <AlertTitle>Smart Shift unavailable</AlertTitle>
                <AlertDescription>{SMART_SHIFT_COPY.cannotCompareMessage}</AlertDescription>
            </Alert>
        );
    }

    const activeChoice: SmartShiftChoiceID =
        presentation.kind === 'verdict' && presentation.verdict.isNow ? 'now' : selectedChoice;
    const activeJob =
        (selectedJobId ? model.jobs.find(j => j.id === selectedJobId) : undefined) ?? model.jobs[0] ?? null;
    const estimatedSocByJob = evForecast
        ? new Map(evForecast.vehicles.map(v => [v.vehicleJobId, v.estimatedSoc]))
        : undefined;

    return (
        <div className="space-y-4">
            {errorMessage ? (
                <Alert variant="danger">
                    <AlertDescription>{errorMessage}</AlertDescription>
                </Alert>
            ) : null}

            {model.jobs.length > 0 ? (
                <JobSelectorBar
                    jobs={model.jobs}
                    selectedJobId={selectedJobId}
                    estimatedSocByJob={estimatedSocByJob}
                    confirmingCharge={confirmingCharge}
                    isUpdating={isUpdating || hasPendingCarEdit}
                    onSelectJob={handleSelectJob}
                    onManageJobs={() => setManageOpen(true)}
                    onQuickEditCar={handleQuickEditCar}
                />
            ) : null}

            {evForecast && activeJob?.kind === 'car' ? (
                <EvCalendarForecastCard
                    key={JSON.stringify([siteId, activeJob.id])}
                    efficiencyMiPerKwh={activeJob.carSettings?.efficiencyMiPerKwh}
                    updatingCar={isUpdating || hasPendingCarEdit}
                    onEditEfficiency={() => setManageOpen(activeJob.id)}
                    siteId={siteId}
                    selectedJobId={activeJob.id}
                    forecast={evForecast}
                    onRetry={() => {
                        retryGenerationRef.current += 1;
                        setRetryGeneration(retryGenerationRef.current);
                        return refreshEvForecast(true);
                    }}
                    onConfirmingCharge={setConfirmingCharge}
                    onForecastUpdated={(next, jobs, confirmedJobId) => {
                        evForecastVersionRef.current += 1;
                        // The mutation may predate a home move or be the sync that fixed it.
                        // Verify distances independently of the pricing request.
                        const recheck = staleDistances.current || retryGeneration !== retryGenerationRef.current;
                        if (recheck) {
                            if (confirmedJobId) {
                                // Use the saved job charge until the new forecast arrives.
                                setEvForecast(current => current && ({
                                    ...current,
                                    vehicles: current.vehicles.filter(v => v.vehicleJobId !== confirmedJobId),
                                }));
                            }
                            void refreshEvForecast();
                        } else {
                            staleDistances.current = Boolean(next?.hasStaleTripEstimates);
                            setEvForecast(next);
                        }
                        if (!jobs) return;
                        // Both outcomes return current jobs, even if pricing later fails.
                        setModel(current => current && { ...current, jobs });
                        void refreshSmartShift(activeJob.id, !recheck).catch(() => {
                            setErrorMessage(confirmedJobId
                                ? 'Charge saved. Could not refresh Smart Shift recommendations.'
                                : 'Could not refresh Smart Shift recommendations.');
                        });
                    }}
                />
            ) : null}

            <div
                aria-busy={isUpdating}
                className={`space-y-4 transition-opacity duration-150 motion-reduce:transition-none ${
                    isUpdating ? 'opacity-65' : 'opacity-100'
                }`}
            >
                {presentation.kind === 'no-jobs' ? (
                    <SectionCard>
                        <div className="space-y-3 py-4 text-center">
                            <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
                                No saved jobs yet
                            </h2>
                            <p className="mx-auto max-w-md text-sm text-slate-600 dark:text-slate-300">
                                Add a job like charging your car or running the dishwasher to see the cheapest
                                time to start.
                            </p>
                            <div>
                                <Button type="button" onClick={() => setManageOpen(true)}>
                                    Add a Job
                                </Button>
                            </div>
                        </div>
                    </SectionCard>
                ) : presentation.kind === 'blocked' ? (
                    <SectionCard>
                        <div className="space-y-3 py-2">
                            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                                Smart Shift unavailable
                            </h2>
                            <p className="text-sm text-slate-600 dark:text-slate-300">{presentation.message}</p>
                            {model.unavailableReason === 'missingTariff' ? (
                                <div>
                                    <Link tabIndex={0}
                                        href={siteSettingsHref(siteId, 'billing')}
                                        className="text-sm font-medium text-blue-600 hover:underline dark:text-blue-400"
                                    >
                                        Open Settings to add a rate plan →
                                    </Link>
                                </div>
                            ) : null}
                        </div>
                    </SectionCard>
                ) : (
                    <>
                        <SmartShiftVerdictCard
                            verdict={presentation.verdict}
                            selectedChoice={activeChoice}
                            onSelectChoice={setSelectedChoice}
                            onSelectBetterJob={handleSelectJob}
                            betterJobHint={presentation.verdict.betterJobHint}
                        />
                        <SmartShiftBankChart
                            verdict={presentation.verdict}
                            selectedChoice={activeChoice}
                            tappedPeriodKey={tappedPeriodKey}
                            usesSolar={model.usesSolar}
                            solarAttribution={model.solarAttribution}
                            onSelectBar={key =>
                                setTappedPeriodKey(prev => (prev === key ? null : key))
                            }
                            onSelectSlot={() => setSelectedChoice('recommended')}
                        />
                        <SmartShiftDetailsPanel
                            verdict={presentation.verdict}
                            selectedChoice={activeChoice}
                            energyDataThrough={model.energyDataThrough}
                            timeZone={model.site.timezone}
                        />
                    </>
                )}
            </div>

            <ManageJobsDialog
                open={Boolean(manageOpen)}
                editEfficiencyId={typeof manageOpen === 'string' ? manageOpen : null}
                jobs={model.jobs}
                onClose={() => setManageOpen(false)}
                onCreateJob={handleCreateJob}
                onUpdateJob={handleUpdateJob}
                onDeleteJob={handleDeleteJob}
                onDuplicateJob={handleDuplicateJob}
                onReorderJobs={handleReorderJobs}
            />
        </div>
    );
}

import { useEffect, useRef, useState } from 'react';
import type { EvCalendarForecastDTO } from '@/features/ev-calendar/contracts/forecast';

type Forecast = EvCalendarForecastDTO;
type RefreshResult = 'idle' | 'failed' | 'stale';

async function readForecast(siteId: string, sync: boolean, signal?: AbortSignal) {
    const path = `/api/site/${encodeURIComponent(siteId)}/ev-calendar/forecast`;
    const res = await fetch(sync ? path : `${path}?sync=0`, { cache: 'no-store', signal });
    if (!res.ok || signal?.aborted) return null;
    const { forecast } = await res.json() as { forecast?: Forecast };
    return forecast?.siteId === siteId ? forecast : null;
}

// A new server render resets the forecast even when it reuses the previous forecast object.
export function useSmartShiftForecast(siteId: string, snapshot: { evForecast: Forecast | null }) {
    const [previous, setPrevious] = useState(snapshot);
    const [evForecast, setEvForecast] = useState(snapshot.evForecast);
    if (previous !== snapshot) {
        setPrevious(snapshot);
        setEvForecast(snapshot.evForecast);
    }
    // Monotonic guard so a background syncPending refetch never overwrites a newer user update.
    const evForecastVersionRef = useRef(0);
    // Each rendered card captures its generation. A retry can restore fresh distances
    // before a write from a previous card returns, so the stale flag alone is insufficient.
    const retryGenerationRef = useRef(0);
    const [retryGeneration, setRetryGeneration] = useState(0);
    // An action can finish in the same render batch as the read that invalidated distances.
    const staleDistances = useRef(Boolean(snapshot.evForecast?.hasStaleTripEstimates));
    useEffect(() => {
        evForecastVersionRef.current += 1;
        staleDistances.current = Boolean(snapshot.evForecast?.hasStaleTripEstimates);
    }, [siteId, snapshot]);

    function accept(forecast: Forecast) {
        staleDistances.current = Boolean(forecast.hasStaleTripEstimates);
        setEvForecast(forecast);
    }

    async function refreshEvForecast(sync = false): Promise<RefreshResult> {
        if (!evForecast && !snapshot.evForecast) return 'failed';
        const version = ++evForecastVersionRef.current;
        try {
            const forecast = await readForecast(siteId, sync);
            if (!forecast || version !== evForecastVersionRef.current) return 'failed';
            accept(forecast);
            return staleDistances.current ? 'stale' : 'idle';
        } catch {
            return 'failed';
        }
    }

    const pending = Boolean(evForecast?.syncPending);
    const generatedAt = evForecast?.generatedAt;
    useEffect(() => {
        if (!pending) return;
        const controller = new AbortController();
        const version = evForecastVersionRef.current;
        void readForecast(siteId, true, controller.signal).then(forecast => {
            if (forecast && !controller.signal.aborted && version === evForecastVersionRef.current) {
                accept(forecast);
            }
        }).catch(() => {
            // Keep the cached forecast on transient refresh failure.
        });
        return () => controller.abort();
    }, [siteId, pending, generatedAt, snapshot]);

    function retryForecast() {
        retryGenerationRef.current += 1;
        setRetryGeneration(retryGenerationRef.current);
        return refreshEvForecast(true);
    }

    function applyForecastUpdate(next: Forecast, confirmedJobId?: string) {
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
            accept(next);
        }
        return recheck;
    }

    return { evForecast, refreshEvForecast, retryForecast, applyForecastUpdate };
}

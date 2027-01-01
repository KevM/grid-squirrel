import { useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { createRatePlanClient } from '@/features/rate-plans/components/rate-plan-client';
import type { SiteTariffsTimelineResponse } from '@/features/rate-plans/contracts/tariff-contract';

type RefreshStatus = { type: 'success' | 'error'; message: string };

export function useBillingTimeline(siteId: string, initial: SiteTariffsTimelineResponse | null) {
    const router = useRouter();
    const client = useMemo(() => createRatePlanClient(siteId), [siteId]);
    const [override, setTimelineOverride] = useState<SiteTariffsTimelineResponse | null>(null);
    const timeline = override ?? initial;
    const [refreshLoading, setRefreshLoading] = useState(false);
    const [retryLoading, setRetryLoading] = useState(false);
    const [refreshStatus, setRefreshStatus] = useState<RefreshStatus | null>(null);

    useEffect(() => {
        const status = timeline?.reattribution?.status;
        if (status !== 'pending' && status !== 'running') return;
        // A new timeline or an explicit action supersedes an in-flight background read.
        if (refreshLoading || retryLoading) return;
        let active = true;
        let pending = false;
        const timer = setInterval(async () => {
            if (pending) return;
            pending = true;
            const result = await client.loadTimeline();
            pending = false;
            if (active && result.ok && result.data) setTimelineOverride(result.data);
        }, 3000);
        return () => {
            active = false;
            clearInterval(timer);
        };
    }, [client, timeline, refreshLoading, retryLoading]);

    async function handleRefreshTariffs() {
        setRefreshLoading(true);
        setRefreshStatus(null);
        try {
            const result = await client.refreshFromTesla();
            if (!result.ok) {
                setRefreshStatus({ type: 'error', message: result.message });
                return;
            }
            if (result.data?.timeline) setTimelineOverride(result.data.timeline);
            setRefreshStatus({
                type: 'success',
                message: result.data?.updatedFromTesla ? 'Rate plan updated' : 'Rate plan is up to date',
            });
            router.refresh();
        } finally {
            setRefreshLoading(false);
        }
    }

    async function handleRetryReattribution() {
        setRetryLoading(true);
        setRefreshStatus(null);
        try {
            const result = await client.retryReattribution();
            if (!result.ok) {
                setRefreshStatus({ type: 'error', message: result.message });
                return;
            }
            setTimelineOverride(result.data);
            router.refresh();
        } finally {
            setRetryLoading(false);
        }
    }

    return { client, timeline, setTimelineOverride, handleRefreshTariffs, refreshLoading,
        refreshStatus, handleRetryReattribution, retryLoading };
}

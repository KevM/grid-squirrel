'use client';

import { useEffect, useState } from 'react';

import { ErrorPanel, LoadingPanel } from '@/components/ui/AsyncState';
import { Button } from '@/components/ui/Button';
import { PageHeader } from '@/components/ui/PageHeader';
import { PageShell } from '@/components/ui/PageShell';
import { SectionCard } from '@/components/ui/SectionCard';
import { StatusPill } from '@/components/ui/StatusPill';

import { healthResponse, type HealthResponse } from '../contracts/health';

type State = { loading: true } | { data: HealthResponse } | { error: string };

export default function HealthPage() {
    const [state, setState] = useState<State>({ loading: true });
    const [attempt, setAttempt] = useState(0);
    function refresh() {
        setState({ loading: true });
        setAttempt(previous => previous + 1);
    }

    useEffect(() => {
        const controller = new AbortController();
        const { signal } = controller;
        async function load() {
            try {
                const response = await fetch('/api/health', { signal });
                // A public outage is a valid report even though its HTTP status is 503.
                const parsed = healthResponse.safeParse(await response.json());
                if (!parsed.success || (!response.ok && !(response.status === 503 &&
                    'status' in parsed.data && parsed.data.status === 'error'))) {
                    throw new Error('Unexpected health response');
                }
                if (!signal.aborted) setState({ data: parsed.data });
            } catch {
                if (!signal.aborted) setState({ error: 'Unable to read system status.' });
            }
        }
        void load();
        return () => controller.abort();
    }, [attempt]);

    if ('loading' in state) {
        return (
            <PageShell maxWidth="lg">
                <LoadingPanel title="Checking status…" />
            </PageShell>
        );
    }

    if ('error' in state) {
        return (
            <PageShell maxWidth="lg">
                <ErrorPanel title="Failed to load health check" message={state.error} action={<Button onClick={refresh}>Refresh</Button>} />
            </PageShell>
        );
    }

    const { data } = state;
    const schemaDetails = 'schema' in data && data.schema.status === 'ok' ? data.schema.details : null;

    return (
        <PageShell maxWidth="lg" className="space-y-6">
            <PageHeader
                title="System Health Check"
                actions={(
                    <Button onClick={refresh}>
                        Refresh
                    </Button>
                )}
            />

            {'status' in data ? (
                <SectionCard
                    title="Overall Status"
                    action={<StatusPill status={data.status} />}
                >
                    <p className="text-sm text-gray-600 dark:text-gray-400">
                        Status: <span className="font-semibold">{data.status}</span>. Sign in as an administrator to see full details.
                    </p>
                </SectionCard>
            ) : (
                <div className="grid gap-6">
                    <SectionCard
                        title="Database"
                        action=<StatusPill status={data.database.status} />
                    >
                        <p className="font-mono text-sm text-gray-600 dark:text-gray-400">
                            {data.database.message}
                        </p>
                    </SectionCard>

                    <SectionCard
                        title="Data Storage"
                        action=<StatusPill status={data.schema.status} />
                    >
                        <div className="space-y-3">
                            {schemaDetails ? (
                                <div className="grid grid-cols-1 gap-4 text-center sm:grid-cols-2">
                                    <div className="rounded-lg border border-gray-200 bg-gray-50 p-3 dark:border-zinc-700 dark:bg-zinc-700">
                                        <div className="text-2xl font-bold text-gray-900 dark:text-white">{schemaDetails.sites}</div>
                                        <div className="text-xs text-gray-500 dark:text-gray-400">Sites</div>
                                    </div>
                                    <div className="rounded-lg border border-gray-200 bg-gray-50 p-3 dark:border-zinc-700 dark:bg-zinc-700">
                                        <div className="text-2xl font-bold text-gray-900 dark:text-white">{schemaDetails.energyDays}</div>
                                        <div className="text-xs text-gray-500 dark:text-gray-400">Stored Days</div>
                                    </div>
                                </div>
                            ) : null}
                            {data.schema.status === 'error' ? (
                                <p className="text-sm text-red-700 dark:text-red-400">{data.schema.message}</p>
                            ) : null}
                        </div>
                    </SectionCard>

                    <SectionCard
                        title="Tesla API"
                        action=<StatusPill status={data.tesla.status} />
                    >
                        <p className="mb-2 font-mono text-sm text-gray-600 dark:text-gray-400">
                            {data.tesla.message}
                        </p>
                    </SectionCard>

                    <SectionCard
                        title="Environment"
                        action=<StatusPill status={data.env.status} />
                    >
                        <pre className="overflow-auto rounded-lg bg-gray-100 p-4 text-xs dark:bg-zinc-900">
                            {JSON.stringify(data.env.details, null, 2)}
                        </pre>
                    </SectionCard>
                </div>
            )}
        </PageShell>
    );
}

'use client';

import React, { useState } from 'react';
import NILMChart from '@/features/history/components/NILMChart';
import { DateNavigator, DateNavigatorButton, DateNavigatorContent } from '@/components/ui/DateNavigator';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/Card';
import { Alert, AlertDescription } from '@/components/ui/Alert';
import { Spinner } from '@/components/ui/Spinner';
import { useSearchParams, useRouter, usePathname } from 'next/navigation';
import { todayDateStrInTimeZone } from '@/lib/format-utils';
import { DateField } from '@/components/ui/DateField';
import { useHistoryChart } from '../use-history-chart';
import { historyPickerMinDate } from '../domain/history-days-urls';
import type { DayRecordJson } from '@/lib/day-records';
import type { HistoryAccess } from '@/features/full-history/contracts/history-access-contract';
import { FullHistoryNote } from '@/features/full-history/components/FullHistoryNote';

interface LoadAnalysisClientPageProps {
    siteId: string;
    siteName: string;
    defaultDate?: string;
    savedOnly?: boolean;
    siteTimezone: string;
    /** First date the picker offers (YYYY-MM-DD): the site's install day. */
    earliestDate: string;
    displayMode: 'SITE' | 'BROWSER';
    historyAccess: HistoryAccess | null;
    installed: string;
}

function formatYmd(ymd: string): string {
    const [y, m, d] = ymd.split('-').map(Number);
    return new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
        .format(new Date(Date.UTC(y, m - 1, d)));
}

/** The chart's empty-state message for a day, given the site's history start (YYYY-MM-DD). */
export function emptyMessageForDay(status: DayRecordJson['status'] | null, date: string, historyStart: string | null): string {
    switch (status) {
        case 'empty':
            return 'No energy readings were recorded by Tesla for this day.';
        case 'missing':
            if (historyStart && date < historyStart) {
                return `Tesla has no history for this day. History for this system starts ${formatYmd(historyStart)}.`;
            }
            return 'History for this day has not been imported yet.';
        case 'open':
            return 'Waiting for today’s first energy readings.';
        default:
            return 'Nothing to chart for this day.';
    }
}

function formatKwh(wh: number): string {
    return `${(wh / 1000).toFixed(1)} kWh`;
}

export default function LoadAnalysisClientPage({ siteId, defaultDate, siteTimezone, earliestDate, displayMode, historyAccess, installed, savedOnly = false }: LoadAnalysisClientPageProps) {
    const router = useRouter();
    const pathname = usePathname();
    const searchParams = useSearchParams();

    const initialDate = searchParams.get('date') || defaultDate || todayDateStrInTimeZone(siteTimezone);

    const [date, setDate] = useState<string>(initialDate);
    const minDate = historyPickerMinDate(earliestDate, displayMode);

    // Sync state with URL using the render-phase pattern:
    // https://react.dev/reference/react/useState#storing-information-from-previous-renders
    const [syncedSearchDate, setSyncedSearchDate] = useState<string | null>(searchParams.get('date'));
    const currentSearchDate = searchParams.get('date');
    if (currentSearchDate !== syncedSearchDate) {
        setSyncedSearchDate(currentSearchDate);
        if (currentSearchDate && currentSearchDate !== date) {
            setDate(currentSearchDate);
        }
    }

    const updateUrl = (newDate: string) => {
        const params = new URLSearchParams(searchParams);
        params.set('date', newDate);
        router.push(`${pathname}?${params.toString()}`);
    };

    const displayDateStr = React.useMemo(() => {
        const [y, m, d] = date.split('-').map(Number);
        const dt = new Date(Date.UTC(y, m - 1, d));
        return new Intl.DateTimeFormat('en-US', {
            weekday: 'short', month: 'short', day: 'numeric', year: 'numeric',
            timeZone: 'UTC',
        }).format(dt);
    }, [date]);

    const isToday = React.useMemo(() => {
        const now = new Date();
        const todayStr = new Intl.DateTimeFormat('en-CA', {
            timeZone: displayMode === 'SITE' ? siteTimezone : undefined,
            year: 'numeric', month: '2-digit', day: '2-digit',
        }).format(now);
        return date === todayStr;
    }, [date, siteTimezone, displayMode]);

    const isDarkMode = React.useSyncExternalStore(
        (onStoreChange) => {
            const darkThemeMq = window.matchMedia('(prefers-color-scheme: dark)');
            darkThemeMq.addEventListener('change', onStoreChange);
            return () => darkThemeMq.removeEventListener('change', onStoreChange);
        },
        () => window.matchMedia('(prefers-color-scheme: dark)').matches,
        () => false,
    );

    const { points: data, status: dayStatus, totals, historyStart, loading, readFailed } = useHistoryChart({
        siteId, date, displayMode, siteTimezone, minDate, live: isToday && !savedOnly,
    });

    const today = todayDateStrInTimeZone(siteTimezone);
    const selectDate = (next: string) => {
        if (!next || next === date) return;
        setDate(next);
        updateUrl(next);
    };

    const changeDate = (days: number) => {
        const d = new Date(date + 'T00:00:00');
        d.setDate(d.getDate() + days);
        const y = d.getFullYear();
        const m = String(d.getMonth() + 1).padStart(2, '0');
        const day = String(d.getDate()).padStart(2, '0');
        const newDate = `${y}-${m}-${day}`;
        setDate(newDate);
        updateUrl(newDate);
    };

    return (
        <div className="text-gray-900 dark:text-gray-100 font-sans transition-colors duration-300">
            <Card className="mb-8 overflow-hidden">
                <CardHeader className="bg-gray-50 dark:bg-gray-900/50 flex flex-col sm:flex-row sm:flex-wrap gap-4 sm:justify-between sm:items-center">
                    <CardTitle>Usage History</CardTitle>

                    <div className="flex w-80 max-w-full items-center self-end sm:self-auto">
                        <DateNavigator className="w-full items-start! [&>button]:mt-1">
                            <DateNavigatorButton
                                onClick={() => changeDate(-1)}
                                direction="prev"
                                disabled={loading || date <= minDate}
                            />

                            <DateNavigatorContent>
                                <DateField
                                    id="history-date"
                                    label="Date"
                                    value={date}
                                    year={today.slice(0, 4)}
                                    min={minDate}
                                    max={today}
                                    onCommit={selectDate}
                                    displayLabel={displayDateStr + (isToday ? ' (Today)' : '')}
                                />
                            </DateNavigatorContent>

                            <DateNavigatorButton
                                onClick={() => changeDate(1)}
                                direction="next"
                                disabled={loading || date >= today}
                            />
                        </DateNavigator>
                    </div>
                </CardHeader>

                <CardContent className="p-4 pt-4">
                    {!loading && dayStatus === 'gapped' && (
                        <Alert className="mb-4">
                            <AlertDescription>
                                Some 5-minute readings are missing for this day.
                            </AlertDescription>
                        </Alert>
                    )}

                    {!loading && totals && data.length > 0 && (
                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-4 text-xs">
                            <div className="rounded-lg border border-gray-200 dark:border-gray-800 px-3 py-2">
                                <div className="text-gray-600 dark:text-gray-400">Home</div>
                                <div className="font-semibold text-sm">{formatKwh(totals.loadWh)}</div>
                            </div>
                            <div className="rounded-lg border border-gray-200 dark:border-gray-800 px-3 py-2">
                                <div className="text-gray-600 dark:text-gray-400">Solar</div>
                                <div className="font-semibold text-sm">{formatKwh(totals.solarWh)}</div>
                            </div>
                            <div className="rounded-lg border border-gray-200 dark:border-gray-800 px-3 py-2">
                                <div className="text-gray-600 dark:text-gray-400">Grid in / out</div>
                                <div className="font-semibold text-sm">{formatKwh(totals.importWh)} / {formatKwh(totals.exportWh)}</div>
                            </div>
                            <div className="rounded-lg border border-gray-200 dark:border-gray-800 px-3 py-2">
                                <div className="text-gray-600 dark:text-gray-400">Battery in / out</div>
                                <div className="font-semibold text-sm">{formatKwh(totals.chargeWh)} / {formatKwh(totals.dischargeWh)}</div>
                            </div>
                        </div>
                    )}

                    {loading ? (
                        <div className="h-[500px] w-full flex items-center justify-center">
                            <div className="flex items-center gap-2 text-gray-500 dark:text-gray-400">
                                <Spinner />
                                <span>Loading High-Fidelity Data...</span>
                            </div>
                        </div>
                    ) : (
                        <NILMChart
                            data={data}
                            isDarkMode={isDarkMode}
                            siteTimezone={siteTimezone}
                            displayMode={displayMode}
                            emptyMessage={readFailed ? 'Couldn’t load saved readings. Try again.'
                                : savedOnly && (dayStatus === 'missing' || dayStatus === 'open' || dayStatus === null)
                                    ? 'No readings were saved for this day.'
                                    : emptyMessageForDay(dayStatus, date, historyStart)}
                        />
                    )}

                    {!loading && historyAccess?.loadedBack && date <= historyAccess.loadedBack && (
                        <div className="mt-4">
                            <FullHistoryNote siteId={siteId} access={historyAccess} installed={installed} />
                        </div>
                    )}
                </CardContent>
            </Card>
        </div>
    );
}

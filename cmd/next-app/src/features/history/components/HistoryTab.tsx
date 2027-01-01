'use client';

import LoadAnalysisClientPage from '@/features/history/components/LoadAnalysisClientPage';
import type { HistoryAccess } from '@/features/full-history/contracts/history-access-contract';

export interface HistoryTabProps {
    siteId: string;
    savedOnly: boolean;
    siteName: string;
    defaultDate: string;
    siteTimezone: string;
    /** First date the picker offers (YYYY-MM-DD): the site's install day. */
    earliestDate: string;
    displayMode: 'SITE' | 'BROWSER';
    /** The full-history state; the gate line shows where the stored history runs out. */
    historyAccess: HistoryAccess | null;
    /** The site's install day (site-local YYYY-MM-DD). */
    installed: string;
}

/** The History tab's content. Loaded only when History is the selected tab (see `SiteTabPanels`). */
export default function HistoryTab(props: HistoryTabProps) {
    return <div className="space-y-8"><LoadAnalysisClientPage {...props} /></div>;
}

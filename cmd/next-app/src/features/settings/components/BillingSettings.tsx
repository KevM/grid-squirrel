'use client';

import { useBillingTimeline } from '../use-billing-timeline';
import { BillingStartDayForm } from '@/features/settings/components/BillingStartDayForm';
import { Card, CardHeader, CardTitle, CardContent } from '@/components/ui/Card';
import type { SiteTariffsTimelineResponse } from '@/features/rate-plans/contracts/tariff-contract';
import { TariffList } from '@/features/rate-plans/components/TariffList';

export function BillingSettings({ siteId, billingDay, tariffTimeline }: {
    siteId: string;
    billingDay: number;
    tariffTimeline: SiteTariffsTimelineResponse | null;
}) {
    const { client, timeline, setTimelineOverride, handleRefreshTariffs, refreshLoading,
        refreshStatus, handleRetryReattribution, retryLoading } = useBillingTimeline(siteId, tariffTimeline);

    return (
        <div className="space-y-6">
            <Card>
                <CardHeader>
                    <CardTitle>Billing Cycle</CardTitle>
                </CardHeader>
                <CardContent className="space-y-6">
                    <div>
                        <BillingStartDayForm siteId={siteId} initialDay={billingDay} />
                        <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
                            Calculates monthly usage starting from this day.
                        </p>
                    </div>
                </CardContent>
            </Card>

            <TariffList
                client={client}
                timeline={timeline}
                onRefresh={handleRefreshTariffs}
                refreshLoading={refreshLoading}
                refreshStatus={refreshStatus}
                onRetryReattribution={handleRetryReattribution}
                retryLoading={retryLoading}
                onTimelineUpdated={setTimelineOverride}
            />
        </div>
    );
}

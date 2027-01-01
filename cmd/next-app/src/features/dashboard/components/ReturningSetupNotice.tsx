'use client';

import Link from 'next/link';
import { useNoticeDismissal } from '../use-notice-dismissal';
import { siteSettingsHref } from '@/lib/site-settings';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/Alert';
import { Button } from '@/components/ui/Button';

export const returningSetupExplanation = 'Your previous Tesla connection was inactive when we updated Grid Squirrel. Your energy history starts again from this setup. Earlier readings, bills and rate plans won’t carry over.';

// Imports can populate the dashboard before the billing dialog is ever shown.
export function ReturningSetupNotice({ siteId }: { siteId: string }) {
    const key = 'returning-setup-' + siteId;
    const { dismissed, dismiss } = useNoticeDismissal(key, 'device');
    if (dismissed) return null;

    return (
        <Alert className="mb-4">
            <AlertTitle>Welcome back to Grid Squirrel</AlertTitle>
            <AlertDescription>{returningSetupExplanation}</AlertDescription>
            <AlertDescription className="mt-2">
                Check your <Link tabIndex={0} className="underline" href={siteSettingsHref(siteId, 'billing')}>billing cycle and rate plan</Link> for bill estimates.
                If you used a TRMNL display, <Link tabIndex={0} className="underline" href={siteSettingsHref(siteId, 'connections')}>pair it again</Link>.
            </AlertDescription>
            <Button className="mt-3" variant="outline" onClick={dismiss}>Dismiss</Button>
        </Alert>
    );
}

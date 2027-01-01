'use client';

import { Suspense } from 'react';
import { useSearchParams } from 'next/navigation';
import { LoadingPanel } from '@/components/ui/AsyncState';
import { PageShell } from '@/components/ui/PageShell';
import { ManageDisplay } from '@/features/trmnl/components/ManageDisplay';

function ManageContent() {
    const searchParams = useSearchParams();
    const uuid = searchParams.get('uuid');
    const pluginSettingIdParam = searchParams.get('plugin_setting_id') || searchParams.get('plugin_id');
    return <ManageDisplay key={uuid} uuid={uuid} pluginSettingIdParam={pluginSettingIdParam} />;
}

export default function Page() {
    return (
        <Suspense fallback={<PageShell maxWidth="7xl"><LoadingPanel title="Loading TRMNL settings" /></PageShell>}>
            <ManageContent />
        </Suspense>
    );
}

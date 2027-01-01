'use client';

import { useState } from 'react';
import { PageShell } from '@/components/ui/PageShell';
import { PageHeader } from '@/components/ui/PageHeader';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/Tabs';
import { EmergencyControls } from './EmergencyControls';
import { SystemAnnouncementsManager } from '@/features/announcements/components/SystemAnnouncementsManager';

type AdminTab = 'announcements' | 'controls';

export function AdminDashboard() {
    const [activeTab, setActiveTab] = useState<AdminTab>('controls');

    return (
        <PageShell maxWidth="7xl" padding="default">
            <div className="space-y-6">
                <PageHeader
                    title="Admin Dashboard"
                    description="Manage emergency controls and system announcements."
                />

                <Tabs value={activeTab} onValueChange={(value) => setActiveTab(value as AdminTab)} className="space-y-6">
                    <TabsList>
                        <TabsTrigger value="announcements">System Announcements</TabsTrigger>
                        <TabsTrigger value="controls">Emergency controls</TabsTrigger>
                    </TabsList>

                    <TabsContent value="controls">{activeTab === 'controls' && <EmergencyControls />}</TabsContent>

                    <TabsContent value="announcements">
                        <SystemAnnouncementsManager />
                    </TabsContent>
                </Tabs>
            </div>
        </PageShell>
    );
}

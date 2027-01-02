'use client';

import { useReducer, useState } from 'react';
import Link from 'next/link';
import { siteSettingsHref } from '@/lib/site-settings';
import { PageBreadcrumbs } from '@/components/PageBreadcrumbs';
import { ScreenRotation } from './ScreenRotation';
import { PreviewSize } from '@/features/trmnl/components/ScreenPreview';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/Alert';
import { Button } from '@/components/ui/Button';
import { Card, CardBody, CardHeader, CardTitle } from '@/components/ui/Card';
import { Label, Select } from '@/components/ui/Form';
import { PageHeader } from '@/components/ui/PageHeader';
import { PageShell } from '@/components/ui/PageShell';
import { SectionCard } from '@/components/ui/SectionCard';
import {
    MAX_TRMNL_COMPONENT_SCREENS,
    type TrmnlComponentScreen,
} from '../domain/trmnl-component-config';
import { ScreenFields } from './ScreenFields';
import { screenDraft } from '../domain/screen-draft';
import { saveScreens, type ManageInitialLoadResult } from './trmnl-manage-client';
import { useScreenLayout } from './use-screen-layout';

export function ScreenEditor({ uuid, sites, initialSite, pluginSettingId, initialScreens }: {
    uuid: string;
    sites: ManageInitialLoadResult['sites'];
    initialSite: string;
    pluginSettingId: number | null;
    initialScreens: TrmnlComponentScreen[];
}) {
    const [selectedSite, setSelectedSite] = useState(initialSite);
    const [draft, dispatch] = useReducer(screenDraft, { screens: initialScreens, selectedId: initialScreens[0]?.id });
    const { screens: componentScreens, selectedId } = draft;
    const [saved, setSaved] = useState<{ site: string; screens: TrmnlComponentScreen[] }>();
    const success = saved?.site === selectedSite && saved.screens === componentScreens;
    const [saving, setSaving] = useState(false);
    const [saveError, setSaveError] = useState('');
    const [previewScale, setPreviewScale] = useState<number>(0.5);
    const editingScreen = componentScreens.find(screen => screen.id === selectedId);

    const { formOffsetPx, rightRailRef, formCardRef, screenCardRefs } =
        useScreenLayout(editingScreen?.id, componentScreens, previewScale);

    const handleSave = async () => {
        if (!selectedSite || !uuid || saving) return;

        setSaving(true);
        setSaved(undefined);
        setSaveError('');

        try {
            const status = await saveScreens(uuid, pluginSettingId, selectedSite, componentScreens);
            if (status >= 200 && status < 300) {
                setSaved({ site: selectedSite, screens: componentScreens });
            } else if (status === 401) {
                setSaveError('Sign in to Grid Squirrel in another tab with the account that installed the plugin. Then try saving again.');
            } else if (status === 403 || status === 404) {
                setSaveError('Couldn’t save changes. In TRMNL, open Configure on the current plugin. If you removed it, reinstall it first. Use the installer’s account with access to this home.');
            } else {
                setSaveError('Couldn’t save changes. Try again in a moment.');
            }
        } catch {
            setSaveError('Couldn’t save changes. Check your connection and try again.');
        } finally {
            setSaving(false);
        }
    };

    const currentSite = sites.find((s) => s.id === selectedSite);

    return (
        <PageShell
            maxWidth="full"
            padding="none"
            className="max-w-[1800px] px-4 pt-2 pb-6 md:px-8 lg:px-16"
        >
                {currentSite && (
                    <PageBreadcrumbs items={[
                        { label: 'Manage' },
                        { label: currentSite.name, href: `/site/${currentSite.id}` },
                        { label: 'Connections', href: siteSettingsHref(currentSite.id, 'connections') },
                        { label: 'TRMNL' }
                    ]} />
                )}
                {!currentSite && (
                    <PageBreadcrumbs items={[
                        { label: 'Manage' },
                        { label: 'TRMNL' }
                    ]} />
                )}

                <PageHeader
                    className="mt-6"
                    title="TRMNL Screens"
                    description="Choose and preview the screens that rotate on your TRMNL display."
                    density="compact"
                />

                <div className="mt-8 grid gap-6 xl:grid-cols-2 min-w-0">
                    <SectionCard className="xl:col-span-2 min-w-0" title="Connection Details" density="compact">
                        {sites.length > 1 ? (
                            <div className="mb-6 space-y-2">
                                <Label htmlFor="trmnl-manage-site-select">Select Site to Display</Label>
                                <Select
                                    id="trmnl-manage-site-select"
                                    value={selectedSite}
                                    onChange={(e) => setSelectedSite(e.target.value)}
                                >
                                    {sites.map((site) => (
                                        <option key={site.id} value={site.id}>{site.name}</option>
                                    ))}
                                </Select>
                            </div>
                        ) : sites.length === 0 ? (
                            <Alert variant="warning" className="mb-6">
                                <AlertTitle>No Energy Sites Found</AlertTitle>
                                <AlertDescription className="mb-3">
                                    We couldn&apos;t find any compatible energy sites associated with your account.
                                </AlertDescription>
                                <Link tabIndex={0} href="/" className="text-sm font-medium underline">
                                    Return to Dashboard
                                </Link>
                            </Alert>
                        ) : null
                        }

                        {currentSite && (
                            <Alert variant="info">
                                <AlertDescription className="text-sm">
                                    Showing <span className="font-semibold">{currentSite.name}</span> ({currentSite.utility}) on this TRMNL display.
                                </AlertDescription>
                            </Alert>
                        )}
                    </SectionCard>

                    <SectionCard
                        title="Screen Configuration"
                        description="Each request rotates to the next screen. Edit a screen to change its component set."
                        className="min-w-0"
                        action={(
                            <div className="flex flex-wrap items-center justify-end gap-2">
                                <Label htmlFor="trmnl-preview-size" className="text-xs">Preview size</Label>
                                <PreviewSize id="trmnl-preview-size" scale={previewScale} onChange={setPreviewScale} />
                                <Button
                                    type="button"
                                    onClick={() => dispatch({ type: 'add', id: `screen-${Date.now()}` })}
                                    disabled={componentScreens.length >= MAX_TRMNL_COMPONENT_SCREENS}
                                    variant="outline"
                                    size="sm"
                                    className="inline-flex gap-1"
                                    aria-label="Add screen"
                                    title="Add screen"
                                >
                                    <span aria-hidden="true">+</span>
                                    <span>Add Screen</span>
                                </Button>
                            </div>
                        )}
                    >
                        <p className="text-xs text-gray-500 dark:text-gray-400 mb-3">
                            Drag the handle, or use the arrow buttons, to reorder screen rotation.
                        </p>

                        <ScreenRotation
                            draft={draft}
                            dispatch={dispatch}
                            selectedSite={selectedSite}
                            previewScale={previewScale}
                            screenCardRefs={screenCardRefs}
                            formCardRef={formCardRef}
                        />
                    </SectionCard>

                    <div ref={rightRailRef} className="relative min-w-0">
                        <Card
                            ref={formCardRef}
                            tabIndex={-1}
                            role="region"
                            aria-label="Screen Components"
                            className="transition-transform duration-300 min-w-0"
                            style={{
                                transform: `translateY(${formOffsetPx}px)`
                            }}
                        >
                            <CardHeader>
                                <CardTitle>Screen Components</CardTitle>
                                <p className="text-sm text-gray-600 dark:text-gray-300">
                                    Editing: <span className="font-semibold">{editingScreen ? editingScreen.name : 'Screen 1'}</span>
                                </p>
                            </CardHeader>
                            <CardBody className="space-y-6">
                                {success ? (
                                    <Alert variant="success">
                                        <AlertDescription>Settings saved.</AlertDescription>
                                    </Alert>
                                ) : null}

                                {editingScreen && (
                                    <ScreenFields config={editingScreen.componentConfig} onChange={patch => dispatch({ type: 'configure', id: editingScreen.id, patch })} />
                                )}

                                {saveError ? (
                                    <Alert variant="danger">
                                        <AlertDescription>{saveError}</AlertDescription>
                                    </Alert>
                                ) : null}

                                <Button onClick={handleSave} disabled={!selectedSite || saving} className="w-full">
                                    {saving ? 'Saving…' : 'Save Changes'}
                                </Button>
                            </CardBody>
                        </Card>
                    </div>
                </div>

                <div className="mt-4 text-center">
                    {pluginSettingId && (
                        <a
                            tabIndex={0}
                            href={`https://trmnl.com/plugin_settings/${pluginSettingId}/edit?force_refresh=true`}
                            target="_blank"
                            rel="noreferrer"
                            className="text-sm text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-300"
                        >
                            Back to TRMNL
                        </a>
                    )}
                </div>
        </PageShell>
    );
}

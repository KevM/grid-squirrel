'use client';

import { useState } from 'react';
import Link from 'next/link';
import { siteSettingsHref } from '@/lib/site-settings';
import { PageBreadcrumbs } from '@/components/PageBreadcrumbs';
import { ScreenCard } from '@/features/trmnl/components/ScreenCard';
import { PreviewSize, ScreenPreview } from '@/features/trmnl/components/ScreenPreview';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/Alert';
import { Button } from '@/components/ui/Button';
import { Card, CardBody, CardHeader, CardTitle } from '@/components/ui/Card';
import { Label, Select } from '@/components/ui/Form';
import { PageHeader } from '@/components/ui/PageHeader';
import { PageShell } from '@/components/ui/PageShell';
import { SectionCard } from '@/components/ui/SectionCard';
import {
    DEFAULT_TRMNL_COMPONENT_CONFIG,
    MAX_TRMNL_COMPONENT_SCREENS,
    type TrmnlComponentConfig,
    type TrmnlComponentScreen,
} from '../domain/trmnl-component-config';
import { ScreenFields } from './ScreenFields';
import { moveInRotation, numberScreens, screenLabel } from '../domain/screen-order';
import { saveScreens, type ManageInitialLoadResult } from './trmnl-manage-client';
import { useScreenLayout } from './use-screen-layout';

interface DropIndicator {
    screenId: string;
    position: 'before' | 'after';
}

export function ScreenEditor({ uuid, sites, initialSite, pluginSettingId, initialScreens }: {
    uuid: string;
    sites: ManageInitialLoadResult['sites'];
    initialSite: string;
    pluginSettingId: number | null;
    initialScreens: TrmnlComponentScreen[];
}) {
    const [selectedSite, setSelectedSite] = useState(initialSite);
    const [componentScreens, setComponentScreens] = useState(initialScreens);
    const [editingScreenId, setEditingScreenId] = useState(initialScreens[0]?.id);
    const [saved, setSaved] = useState<{ site: string; screens: TrmnlComponentScreen[] }>();
    const success = saved?.site === selectedSite && saved.screens === componentScreens;
    const [saving, setSaving] = useState(false);
    const [saveError, setSaveError] = useState('');
    const [reorderStatus, setReorderStatus] = useState('');
    const [previewScale, setPreviewScale] = useState<number>(0.5);
    const [draggingScreenId, setDraggingScreenId] = useState<string | null>(null);
    const [dropIndicator, setDropIndicator] = useState<DropIndicator | null>(null);
    const editingScreen = componentScreens.find(screen => screen.id === editingScreenId) ?? componentScreens[0];

    const updateEditingConfig = (patch: Partial<TrmnlComponentConfig>) => {
        if (!editingScreen) return;
        setComponentScreens((prev) => prev.map((screen) => {
            if (screen.id !== editingScreen.id) return screen;
            return {
                ...screen,
                componentConfig: { ...screen.componentConfig, ...patch }
            };
        }));
    };

    const { formOffsetPx, rightRailRef, formCardRef, screenCardRefs } =
        useScreenLayout(editingScreen?.id, componentScreens, previewScale);

    const handleAddScreen = () => {
        if (componentScreens.length >= MAX_TRMNL_COMPONENT_SCREENS) return;
        const nextIndex = componentScreens.length;
        const newScreen: TrmnlComponentScreen = {
            id: `screen-${Date.now()}`,
            name: screenLabel(nextIndex),
            componentConfig: { ...DEFAULT_TRMNL_COMPONENT_CONFIG }
        };
        setComponentScreens((prev) => [...prev, newScreen]);
        setEditingScreenId(newScreen.id);
    };

    const handleDeleteScreen = (screenId: string) => {
        if (componentScreens.length <= 1) return;
        const screen = componentScreens.find((s) => s.id === screenId);
        if (!screen) return;
        const ok = window.confirm(`Delete ${screen.name}? This cannot be undone.`);
        if (!ok) return;

        const remaining = numberScreens(componentScreens.filter(screen => screen.id !== screenId));
        setComponentScreens(remaining);
        if (editingScreenId === screenId) {
            setEditingScreenId(remaining[0]?.id ?? 'screen-1');
        }
    };

    const reorderScreens = (fromId: string, toId: string, position: 'before' | 'after') => {
        setComponentScreens(prev => moveInRotation(prev, fromId, toId, position));
    };

    // Reordering must work without a pointer, and keep the focus on the screen that moved.
    const moveScreen = (screenId: string, offset: -1 | 1) => {
        const from = componentScreens.findIndex((s) => s.id === screenId);
        const target = componentScreens[from + offset];
        if (!target) return;
        reorderScreens(screenId, target.id, offset < 0 ? 'before' : 'after');
        setReorderStatus(`Screen moved to position ${from + offset + 1} of ${componentScreens.length}`);
        requestAnimationFrame(() => {
            const card = screenCardRefs.current[screenId];
            const same = card?.querySelector<HTMLButtonElement>(`[data-move="${offset}"]:not([aria-disabled])`);
            (same ?? card?.querySelector<HTMLButtonElement>(`[data-move="${-offset}"]`))?.focus();
        });
    };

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
                                    onClick={handleAddScreen}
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

                        <p role="status" className="sr-only">{reorderStatus}</p>

                        <div className="space-y-4">
                            {componentScreens.map((screen, index) => {
                                const isEditing = editingScreen?.id === screen.id;
                                const isDragging = draggingScreenId === screen.id;
                                const isDropBefore = dropIndicator?.screenId === screen.id && dropIndicator.position === 'before' && !isDragging;
                                const isDropAfter = dropIndicator?.screenId === screen.id && dropIndicator.position === 'after' && !isDragging;
                                return (
                                    <div
                                        key={screen.id}
                                        ref={(el) => {
                                            screenCardRefs.current[screen.id] = el;
                                        }}
                                        className="min-w-0"
                                    >
                                        {isDropBefore && (
                                            <div className="h-1.5 rounded bg-blue-500/80 mb-2 animate-pulse" />
                                        )}
                                        <ScreenCard
                                            label={screenLabel(index)}
                                            isEditing={isEditing}
                                            isDragging={isDragging}
                                            canDelete={componentScreens.length > 1}
                                            canMoveUp={index > 0}
                                            canMoveDown={index < componentScreens.length - 1}
                                            onSelect={() => setEditingScreenId(screen.id)}
                                            onEdit={() => {
                                                setEditingScreenId(screen.id);
                                                // The settings are far down the tab order from here.
                                                formCardRef.current?.focus({ preventScroll: true });
                                                formCardRef.current?.scrollIntoView({ block: 'nearest' });
                                            }}
                                            onDelete={() => handleDeleteScreen(screen.id)}
                                            onMove={(offset) => moveScreen(screen.id, offset)}
                                            onDragStart={(e) => {
                                                e.stopPropagation();
                                                e.dataTransfer.effectAllowed = 'move';
                                                e.dataTransfer.setData('text/plain', screen.id);
                                                setDraggingScreenId(screen.id);
                                            }}
                                            onDragEnd={() => {
                                                setDraggingScreenId(null);
                                                setDropIndicator(null);
                                            }}
                                            onDragOver={(e) => {
                                                e.preventDefault();
                                                const rect = e.currentTarget.getBoundingClientRect();
                                                const midpoint = rect.top + rect.height / 2;
                                                setDropIndicator({
                                                    screenId: screen.id,
                                                    position: e.clientY < midpoint ? 'before' : 'after'
                                                });
                                            }}
                                            onDrop={(e) => {
                                                e.preventDefault();
                                                const fromId = e.dataTransfer.getData('text/plain') || draggingScreenId;
                                                const position = dropIndicator?.screenId === screen.id ? dropIndicator.position : 'before';
                                                if (fromId) reorderScreens(fromId, screen.id, position);
                                                setDraggingScreenId(null);
                                                setDropIndicator(null);
                                            }}
                                        >
                                            <ScreenPreview siteId={selectedSite} componentConfig={screen.componentConfig} scale={previewScale} />
                                        </ScreenCard>
                                        {isDropAfter && (
                                            <div className="h-1.5 rounded bg-blue-500/80 mt-2 animate-pulse" />
                                        )}
                                    </div>
                                );
                            })}
                        </div>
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
                                    <ScreenFields config={editingScreen.componentConfig} onChange={updateEditingConfig} />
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

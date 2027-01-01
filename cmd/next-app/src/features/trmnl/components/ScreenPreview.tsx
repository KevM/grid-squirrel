'use client';

import { useEffect, useState } from 'react';
import { Select } from '@/components/ui/Form';
import type { TrmnlComponentConfig } from '../domain/trmnl-component-config';
import { TrmnlLivePreview } from './TrmnlLivePreview';

export function PreviewSize({ id, scale, onChange }: {
    id: string;
    scale: number;
    onChange: (scale: number) => void;
}) {
    return (
        <Select id={id} value={String(scale)} onChange={event => onChange(Number(event.target.value))}
            className="h-8 w-auto min-w-20 px-2 py-1 text-xs">
            {[25, 33, 50, 75, 100].map(percent => (
                <option key={percent} value={percent / 100}>{percent}%</option>
            ))}
        </Select>
    );
}

interface Preview {
    siteId: string;
    config?: string;
    html: string;
    error: string;
}

async function loadMarkup(siteId: string, config: string | undefined, signal: AbortSignal) {
    const params = new URLSearchParams({ site_id: siteId });
    if (config) params.set('component_config', config);
    const res = await fetch(`/api/trmnl/markup?${params}`, { credentials: 'include', signal });
    const data = await res.json();
    if (!res.ok) throw new Error(typeof data?.error === 'string' ? data.error : 'Failed to load preview');
    if (typeof data?.markup !== 'string' || !data.markup) throw new Error('Preview response missing markup');
    return data.markup as string;
}

export function ScreenPreview({ siteId, componentConfig, scale }: {
    siteId: string;
    componentConfig?: TrmnlComponentConfig;
    scale: number;
}) {
    const config = JSON.stringify(componentConfig);
    const [result, setResult] = useState<Preview>();
    useEffect(() => {
        if (!siteId) return;
        const controller = new AbortController();
        const { signal } = controller;
        async function refresh() {
            try {
                const html = await loadMarkup(siteId, config, signal);
                if (!signal.aborted) setResult({ siteId, config, html, error: '' });
            } catch (error) {
                if (!signal.aborted) setResult({
                    siteId, config, html: '',
                    error: error instanceof Error ? error.message : 'Failed to load preview',
                });
            }
        }
        // Only editor inputs need debouncing. Connections uses the saved configuration.
        const timer = config ? setTimeout(refresh, 250) : undefined;
        if (!config) void refresh();
        return () => {
            clearTimeout(timer);
            controller.abort();
        };
    }, [siteId, config]);

    // Keep the previous image during edits, but never across homes.
    const current = result?.siteId === siteId ? result : undefined;
    const loading = Boolean(siteId) && (!current || current.config !== config);
    return (
        <TrmnlLivePreview
            previewHtml={current?.html ?? ''}
            previewError={loading ? '' : current?.error ?? ''}
            previewLoading={loading}
            hasSource={Boolean(siteId)}
            showScaleControls={false}
            displayScaleOverride={scale}
        />
    );
}

'use client';

import { useId } from 'react';
import { updateSankeyRenderer } from '@/features/settings/actions/site-preferences';
import { Label, Select } from '@/components/ui/Form';
import { useDisplayPreference } from '../use-display-preference';

interface SankeyRendererFormProps {
    siteId: string;
    initialRenderer: string;
    options: { id: string; label: string }[];
}

export function SankeyRendererForm({ siteId, initialRenderer, options }: SankeyRendererFormProps) {
    const id = useId();
    const [current, isPending, handleChange] = useDisplayPreference(
        siteId, initialRenderer, 'rendererId', updateSankeyRenderer,
    );

    return (
        <form className="space-y-2">
            <Label htmlFor={id} className="block">Power Diagram Style</Label>
            <Select
                id={id}
                aria-busy={isPending}
                value={current}
                onChange={(e) => handleChange(e.target.value)}
            >
                {options.map(o => (
                    <option key={o.id} value={o.id}>{o.label}</option>
                ))}
            </Select>
            <p className="text-xs text-gray-500 dark:text-gray-400">
                Changes the “Where your power goes” diagram on the Live page.
            </p>
        </form>
    );
}

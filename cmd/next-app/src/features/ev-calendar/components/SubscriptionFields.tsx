import { useId, type ReactNode } from 'react';
import { Input, Label } from '@/components/ui/Form';
import type { SubscriptionDraft } from './settings-client';

export const emptySubscription: SubscriptionDraft = { label: '', taggedOnly: false, maxRoundTripMiles: '300' };

export function SubscriptionFields({ value, onChange, mode, children }: {
    value: SubscriptionDraft;
    onChange: (next: SubscriptionDraft) => void;
    mode: 'create' | 'edit';
    children?: ReactNode;
}) {
    const id = useId();
    const creating = mode === 'create';
    return (
        <>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                    <Label htmlFor={`${id}-label`}>{creating ? 'Name' : 'Calendar name'}</Label>
                    <Input
                        id={`${id}-label`}
                        required={creating}
                        maxLength={80}
                        placeholder={creating ? 'Family Calendar' : undefined}
                        value={value.label}
                        onChange={e => onChange({ ...value, label: e.target.value })}
                    />
                </div>
                <div>
                    <Label htmlFor={`${id}-miles`}>{creating ? 'Max round-trip limit (mi)' : 'Max round trip (mi)'}</Label>
                    <Input
                        id={`${id}-miles`}
                        type="number"
                        min={creating ? 10 : 1}
                        max={2000}
                        step={creating ? 10 : 1}
                        required={creating}
                        value={value.maxRoundTripMiles}
                        onChange={e => onChange({ ...value, maxRoundTripMiles: e.target.value })}
                    />
                </div>
            </div>
            {children}
            <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300">
                <input
                    tabIndex={0}
                    type="checkbox"
                    checked={value.taggedOnly}
                    onChange={e => onChange({ ...value, taggedOnly: e.target.checked })}
                    className="h-4 w-4 rounded border-slate-300 accent-blue-600"
                />
                Only count events with a matching #tag
            </label>
        </>
    );
}

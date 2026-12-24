'use client';

import { useId, useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/Button';
import { useEscapeKey } from '@/lib/use-escape-key';

type Result = 'connected' | 'connected_no_products' | 'no_energy_products';

export function TeslaStatus({ result, children }: { result?: Result; children?: ReactNode }) {
    const id = useId();
    const [mode, setMode] = useState<'closed' | 'preview' | 'pinned'>('closed');
    const open = mode !== 'closed';
    const close = () => setMode('closed');
    useEscapeKey(open, close);

    const connected = result !== 'no_energy_products';
    const updated = result === 'connected' || result === 'connected_no_products';
    const empty = result === 'connected_no_products' || result === 'no_energy_products';
    const status = updated ? 'Tesla connection updated' : connected ? 'Tesla connected' : 'Tesla not connected';
    const label = empty ? `${status}. Tesla shared no energy products.` : status;

    return (
        <div role="presentation" className="relative flex w-fit shrink-0"
            onMouseEnter={() => setMode(current => current === 'closed' ? 'preview' : current)}
            onMouseLeave={() => setMode(current => current === 'preview' ? 'closed' : current)}>
            <Button type="button" appearance="glyph" aria-label={label} aria-expanded={open}
                aria-describedby={open ? id : undefined}
                onFocus={() => setMode('preview')} onBlur={close}
                onClick={event => {
                    event.currentTarget.focus();
                    setMode(mode === 'pinned' ? 'closed' : 'pinned');
                }}>
                {children}
                {updated && (
                    <span aria-hidden="true" className="absolute inset-0 rounded-full ring-2 ring-green-600 dark:ring-green-400 motion-safe:animate-[pulse_1s_ease-in-out_2]" />
                )}
                {connected && (
                    <span aria-hidden="true" className={`absolute -bottom-1 -right-1 grid place-items-center rounded-full bg-green-700 text-white ring-2 ring-white dark:bg-green-400 dark:text-slate-950 dark:ring-slate-900 ${updated ? 'size-6' : 'size-4'}`}>
                        <svg className="size-3/4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
                            <path d="m5 12 4 4L19 6" />
                        </svg>
                    </span>
                )}
                {empty && (
                    <span aria-hidden="true" className={`grid place-items-center rounded-full bg-yellow-100 text-yellow-900 dark:bg-yellow-900 dark:text-yellow-200 ${connected ? 'absolute -left-2 -top-2 size-6' : 'size-10'}`}>
                        <svg className="size-3/4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                            <path d="M3 3l18 18M9 7h9a1 1 0 0 1 1 1v6M15 17H3a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1h1M22 10v4" />
                        </svg>
                    </span>
                )}
            </Button>
            {open && (
                <div className="absolute left-0 top-full z-10 w-max max-w-[min(16rem,65vw)] pt-2">
                    <div role="tooltip" id={id} className="rounded-lg bg-slate-900 px-3 py-2 text-sm text-white shadow-lg dark:bg-slate-100 dark:text-slate-900">
                        {label}
                        {empty && ' Check the Tesla app. If someone else owns the home, ask the owner to invite you.'}
                    </div>
                </div>
            )}
        </div>
    );
}

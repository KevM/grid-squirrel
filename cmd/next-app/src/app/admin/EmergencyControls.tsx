'use client';

import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { SectionCard } from '@/components/ui/SectionCard';
import { controls, type Control, type ControlSnapshot } from '@/lib/emergency-control-types';

const endpoint = '/api/admin/emergency-controls';

async function loadSettings(signal?: AbortSignal): Promise<ControlSnapshot> {
    const response = await fetch(endpoint, { cache: 'no-store', signal });
    if (!response.ok) throw new Error();
    return response.json();
}

export function EmergencyControls() {
    const [snapshot, setSnapshot] = useState<ControlSnapshot>();
    const [busy, setBusy] = useState(true);
    const [message, setMessage] = useState('Loading controls…');

    function refresh(notice = '', signal?: AbortSignal) {
        return loadSettings(signal).then(snapshot => {
            if (signal?.aborted) return;
            setSnapshot(snapshot);
            setMessage(notice);
            setBusy(false);
        }, () => {
            if (signal?.aborted) return;
            setSnapshot(undefined);
            setMessage('Couldn’t check the current settings. Refresh before making changes.');
            setBusy(false);
        });
    }

    useEffect(() => {
        const controller = new AbortController();
        void refresh('', controller.signal);
        return () => controller.abort();
    }, []);

    async function change(control: Control) {
        if (!snapshot || busy) return;
        const paused = !snapshot.state[control];
        const [name, scope] = controls[control];
        if (!window.confirm(`${paused ? 'Pause' : 'Resume'} ${name} for everyone on ${window.location.host}?\n\n${paused ? scope : 'New requests will be allowed again.'}`)) return;
        setBusy(true);
        let notice = 'Couldn’t confirm the change. Check the latest settings below.';
        try {
            const response = await fetch(endpoint, {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ control, paused, revision: snapshot.state.revision }),
            });
            if (response.ok) notice = `${name} ${paused ? 'paused' : 'resumed'}.`;
            else if (response.status === 409) notice = 'Settings changed since you opened this page. Review them before trying again.';
        } catch { /* The update may have committed. Read the current state before the next action. */ }
        await refresh(notice);
    }

    return <SectionCard title="Emergency controls" bodyClassName="space-y-4">
        <p>Changes affect everyone sharing this database. Requests already in progress may finish.</p>
        <Button variant="outline" disabled={busy} onClick={() => { setBusy(true); void refresh(); }}>Refresh settings</Button>
        <p role="status">{message}</p>
        {snapshot && (Object.keys(controls) as Control[]).map(key => {
            const [name, scope] = controls[key];
            const paused = snapshot.state[key];
            return <div key={key} className="flex flex-wrap items-center justify-between gap-3 border-t py-3">
                <div className="max-w-xl"><h3 className="font-semibold">{name} · {paused ? 'Paused' : 'Enabled'}</h3>
                    <p className="text-sm">{scope}</p></div>
                <Button variant={paused ? 'outline' : 'danger-outline'} disabled={busy}
                    aria-label={`${paused ? 'Resume' : 'Pause'} ${name}`} onClick={() => void change(key)}>
                    {paused ? 'Resume' : 'Pause'}
                </Button>
            </div>;
        })}
        {snapshot && <details><summary>Recent changes</summary>
            <ol className="space-y-2 py-2 text-sm">{snapshot.history.map((entry, i) =>
                <li key={i}>{new Date(entry.changed_at).toLocaleString()} · {controls[entry.control][0]} · {entry.paused ? 'Paused' : 'Resumed'} · {entry.actor}</li>)}</ol>
            {!snapshot.history.length && <p>No changes recorded.</p>}
        </details>}
    </SectionCard>;
}

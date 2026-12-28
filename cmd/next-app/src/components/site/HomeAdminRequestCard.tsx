'use client';

import { useState, useSyncExternalStore } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/Button';
import { Checkbox } from '@/components/ui/Form';
import { SectionCard } from '@/components/ui/SectionCard';
import type { HomeAdminRequest } from '@/lib/home-admin-request';

const subscribe = () => () => {};
const neverHidden = () => false;

type Props = { siteId: string; name: string; request: HomeAdminRequest; settings: boolean };

export function HomeAdminRequestCard({ siteId, name, request, settings }: Props) {
    const router = useRouter();
    const claim = request.status === 'claimable';
    const [open, setOpen] = useState(claim);
    const [hidden, setHidden] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [saved, setSaved] = useState<'accept' | 'withdraw' | 'claim'>();
    const assigned = request.status === 'assigned';
    const approved = assigned || request.status === 'approved' || saved === 'claim';
    const declined = request.status === 'declined';
    const persistent = approved || declined;
    const dismissal = approved
        ? 'home-admin-approved-' + request.dismissKey
        : declined
            ? 'home-admin-declined-' + request.dismissKey
            : 'home-admin-' + request.status + '-' + request.key;
    const dismissed = useSyncExternalStore(subscribe, () => {
        try { return (persistent ? localStorage : sessionStorage).getItem(dismissal) === '1'; } catch { return false; }
    }, neverHidden);
    function dismiss() {
        setHidden(true);
        try { (persistent ? localStorage : sessionStorage).setItem(dismissal, '1'); } catch { /* In-memory dismissal still works. */ }
    }
    const pending = request.status === 'pending' || saved === 'accept';
    const held = request.status === 'held';
    const stale = request.status === 'stale';
    if (!settings && (hidden || dismissed)) return null;
    if (declined) return (
        <SectionCard className="mb-4" title="Home admin request declined"
            description={`We couldn’t approve your request for ${name}. Your existing access hasn’t changed.`}>
            <Link tabIndex={0} href="/support" className="text-sm underline">Contact support about this decision</Link>
            {!settings && <Button className="ml-2" variant="outline" size="sm" onClick={dismiss}>Dismiss</Button>}
        </SectionCard>
    );
    if (approved) return (
        <SectionCard className="mb-4" title="Home admin" description={assigned
            ? `You’re the home admin for ${name}. No action needed. Your Powerwall controls haven’t changed.`
            : `You’re an admin for ${name}. Your Powerwall controls haven’t changed.`}>
            {!settings && <Button variant="outline" size="sm" onClick={dismiss}>Dismiss</Button>}
        </SectionCard>
    );

    async function submit(action: 'accept' | 'withdraw' | 'claim', form?: FormData) {
        if (busy) return;
        setBusy(true);
        setError('');
        try {
            const response = await fetch(`/api/site/${encodeURIComponent(siteId)}/home-admin-request`, {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ action, key: action === 'withdraw' ? request.withdrawKey : request.key, authorized: form?.has('authorized'), accepted: form?.has('accepted') }),
            });
            if (response.status === 204) {
                setSaved(action);
                setOpen(false);
                router.refresh();
            } else if ([401, 403, 404, 409].includes(response.status)) {
                setError('Your session or home details changed. Reload this page to check your request.');
            } else {
                setError('We couldn’t save your request. Try again in a moment.');
            }
        } catch {
            setError('We couldn’t confirm the change. Reload this page to check your request.');
        } finally {
            setBusy(false);
        }
    }

    return (
        <SectionCard className="mb-4" density="compact"
            title={claim ? 'Become a home admin' : saved === 'withdraw' ? 'Request withdrawn' : held ? 'Home admin review on hold' : pending ? 'Home admin review requested' : stale ? 'Review your request again' : 'Confirm your home'}
            description={claim ? `You can become an admin for ${name} now. You can also keep using Grid Squirrel without accepting.` : saved === 'withdraw' ? 'Your access hasn’t changed.'
                : held ? 'Review is paused. You can leave your request in place or withdraw it.' : pending
                ? `Your request for ${name} is waiting for review. Your access stays the same until approval.`
                : stale ? 'Your account or home details changed. Confirm them again before we review your request.'
                    : `Do you manage ${name}? You can ask to become its home admin. You can keep using Grid Squirrel either way.`}>
            {open && !pending && !held && <form className="space-y-4 text-sm" onSubmit={event => {
                event.preventDefault();
                void submit(claim ? 'claim' : 'accept', new FormData(event.currentTarget));
            }}>
                <p>Home admins manage who has access and can change shared settings and electricity rates. This role doesn’t grant permission to control equipment.</p>
                {!claim && <p>We’ll check your authority to manage this home before approval. We may contact you at your confirmed email address.</p>}
                <label className="flex items-start gap-2">
                    <Checkbox name="authorized" required className="mt-0.5 shrink-0" />
                    <span>I’m authorized to manage {name} and decide who can access its energy history.</span>
                </label>
                <label className="flex items-start gap-2">
                    <Checkbox name="accepted" required className="mt-0.5 shrink-0" />
                    <span>I accept the home admin role{claim ? '' : ' if approved'}. I understand I’ll keep access to this home’s history even if I disconnect Tesla.</span>
                </label>
                <div className="flex flex-wrap gap-2">
                    <Button type="submit" disabled={busy}>{busy ? 'Submitting…' : claim ? 'Become home admin' : 'Request review'}</Button>
                    <Button type="button" variant="outline" disabled={busy} onClick={() => claim && !settings ? dismiss() : setOpen(false)}>{claim ? 'Not now' : 'Cancel'}</Button>
                </div>
            </form>}
            {!open && !saved && <div className="flex flex-wrap gap-2">
                {!pending && !held && <Button type="button" size="sm" onClick={() => setOpen(true)}>Review responsibilities</Button>}
                {(pending || stale || held) && <Button type="button" size="sm" variant="outline" disabled={busy}
                    onClick={() => void submit('withdraw')}>{busy ? 'Withdrawing…' : 'Withdraw request'}</Button>}
                {!settings && <Button type="button" size="sm" variant="secondary" disabled={busy}
                    onClick={dismiss}>{pending || held ? 'Dismiss' : 'Not now'}</Button>}
            </div>}
            {error && <p role="alert" className="mt-2 text-sm">{error}</p>}
        </SectionCard>
    );
}

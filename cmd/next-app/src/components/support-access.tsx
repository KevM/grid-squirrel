'use client';

import Link from 'next/link';
import { useEffect, useId, useState } from 'react';
import { Button } from './ui/Button';
import { Card, CardContent, CardHeader, CardTitle } from './ui/Card';
import { Input, Label, Textarea } from './ui/Form';

type Grant = { grantId: string; expiresAt: string };
type Consent = { adminId: string; reason: string };

async function loadGrants(url: string): Promise<Grant[]> {
    const response = await fetch(url, { cache: 'no-store' });
    if (!response.ok) throw new Error();
    const rows = await response.json();
    if (!Array.isArray(rows) || !rows.every(row => row && typeof row.grantId === 'string'
        && Number.isFinite(Date.parse(row.expiresAt)))) throw new Error();
    return rows;
}

export function SupportAccess({ siteId, home, showDashboard = false }: { siteId: string; home: string; showDashboard?: boolean }) {
    const id = useId();
    const url = `/api/site/${encodeURIComponent(siteId)}/support-access`;
    const [grants, setGrants] = useState<Grant[] | null>();
    const [review, setReview] = useState<Consent | null>(null);
    const [saving, setSaving] = useState(false);
    const [notice, setNotice] = useState('');
    const [failure, setFailure] = useState('');
    const [revision, setRevision] = useState(0);

    function refresh() {
        setGrants(undefined);
        setRevision(value => value + 1);
    }

    useEffect(() => {
        let current = true;
        loadGrants(url).catch(() => null).then(rows => {
            if (current) setGrants(rows);
        });
        return () => { current = false; };
    }, [url, revision]);

    useEffect(() => {
        if (!grants?.length || saving) return;
        const expiry = Math.min(...grants.map(grant => Date.parse(grant.expiresAt)));
        const remaining = expiry - Date.now();
        const timer = setTimeout(refresh, remaining > 0 ? remaining : 60000);
        return () => clearTimeout(timer);
    }, [grants, saving]);

    async function change(action: Consent | { grantId: string }) {
        if (saving || !grants) return;
        const revoke = 'grantId' in action;
        setSaving(true);
        setNotice('');
        setFailure('');
        setReview(null);
        try {
            const response = await fetch(url, {
                method: revoke ? 'DELETE' : 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(revoke ? action : { ...action, category: 'history_status' }),
            });
            if (response.status !== (revoke ? 204 : 201)) throw new Error();
            setNotice(revoke ? 'Access revoked.' : 'Access granted. Your notification email was accepted for delivery.');
        } catch {
            setFailure(revoke
                ? 'We couldn’t confirm revocation. Check active access below and revoke again if needed.'
                : 'We couldn’t confirm access. Check active access below before trying again, even if you got an email. Check the support ID and your verified email address.');
        } finally {
            refresh();
            setSaving(false);
        }
    }

    return (
        <Card className="mb-6">
            <CardHeader><CardTitle>{home}</CardTitle></CardHeader>
            <CardContent className="space-y-4 text-sm">
                {showDashboard && (
                    <Link href={`/site/${encodeURIComponent(siteId)}`} tabIndex={0} prefetch={false}
                        target="_blank" rel="noopener noreferrer" className="underline">
                        Check dashboard for {home}
                    </Link>
                )}
                <p>Support can only see the status of the latest day in this home’s archive. This is read-only access.
                    Support can’t see energy readings, change settings or control your Powerwall.</p>
                <p>Access ends automatically after 24 hours. Any home member can revoke it sooner.
                    We record each view. Access starts only after our email service accepts a notice to your verified address.</p>
                <h3 className="font-semibold">Active access for this home</h3>
                {(saving || notice) && <p role="status">{saving ? 'Saving…' : notice}</p>}
                {failure && <p role="alert">{failure}</p>}
                {grants === undefined && <p role="status">Checking access…</p>}
                {grants === null && <p role="alert">We couldn’t check access. Try refreshing or sign in again.</p>}
                {grants?.length === 0 && <p>No active access.</p>}
                {grants?.map(grant => (
                    <div key={grant.grantId} className="space-y-2 break-words">
                        <p>Expires <time dateTime={grant.expiresAt}>{new Date(grant.expiresAt).toLocaleString(undefined,
                            { dateStyle: 'medium', timeStyle: 'long' })}</time></p>
                        <Button variant="danger-outline" disabled={saving} onClick={() => change({ grantId: grant.grantId })}
                            aria-label={`Revoke access at ${home} expiring ${new Date(grant.expiresAt).toLocaleString()}`}>Revoke access</Button>
                    </div>
                ))}
                <Button variant="outline" disabled={saving || grants === undefined} onClick={refresh}>Refresh access</Button>
                {review ? (
                    <div className="space-y-3 break-words">
                        <h3 className="font-semibold">Allow support to check archive status for {home}?</h3>
                        <p>Support ID — {review.adminId}</p>
                        <p>Reason — {review.reason}</p>
                        <div className="flex flex-wrap gap-2">
                            <Button disabled={!grants || saving} onClick={() => change(review)}>Grant read-only access for 24 hours</Button>
                            <Button variant="outline" onClick={() => setReview(null)}>Cancel</Button>
                        </div>
                    </div>
                ) : (
                    <form method="post" className="space-y-3" onSubmit={event => {
                        event.preventDefault();
                        if (!grants || saving) return;
                        const data = new FormData(event.currentTarget);
                        const adminId = String(data.get('adminId')).trim();
                        const reason = String(data.get('reason')).replace(/\r\n/g, '\n').trim();
                        if (!adminId || !reason) {
                            setFailure('Enter a support ID and a reason.');
                            return;
                        }
                        setNotice('');
                        setFailure('');
                        setReview({ adminId, reason });
                    }}>
                        <Label htmlFor={id}>ID provided by Grid Squirrel support</Label>
                        <Input id={id} name="adminId" autoComplete="off" required />
                        <Label htmlFor={id + '-reason'}>Reason for access (up to 300 characters)</Label>
                        <Textarea id={id + '-reason'} name="reason" required maxLength={300} />
                        <p>This reason appears in your history. Leave out private details.</p>
                        <Button type="submit" disabled={!grants || saving}>Review access</Button>
                    </form>
                )}
            </CardContent>
        </Card>
    );
}

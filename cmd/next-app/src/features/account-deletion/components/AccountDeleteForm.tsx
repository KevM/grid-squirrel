'use client';

import { useState } from 'react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/Alert';
import { Button } from '@/components/ui/Button';
import { Input, Label } from '@/components/ui/Form';
import { SectionCard } from '@/components/ui/SectionCard';
import type { TeslaAppId } from '@/lib/tesla-apps';
import { ACCOUNT_DELETE_CONFIRMATION } from '../contracts/deletion';
import { requestAccountDeletion } from './account-deletion-request';

export function AccountDeleteForm({ children, teslaApp }: {
    children?: React.ReactNode;
    teslaApp?: TeslaAppId;
}) {
    const [archive, setArchive] = useState<'pending' | 'not_needed' | null>(null);
    const [confirmation, setConfirmation] = useState('');
    const [isDeleting, setIsDeleting] = useState(false);
    const [error, setError] = useState<string | null>(null);

    async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (confirmation !== ACCOUNT_DELETE_CONFIRMATION || isDeleting) return;
        setIsDeleting(true);
        setError(null);
        const result = await requestAccountDeletion();
        if (result.ok) {
            setArchive(result.archive);
            return;
        }
        setError(result.message);
        setIsDeleting(false);
    }

    if (archive) {
        const query = teslaApp ? '?app=' + encodeURIComponent(teslaApp) : '';
        return (
            <SectionCard title="Account deleted" bodyClassName="space-y-4 text-sm">
                <p role="status">Your Grid Squirrel account and its primary records were removed.</p>
                {archive === 'pending' && <p>Archive removal still needs verification. Our cleanup target is seven days.</p>}
                <p>Backup copies may remain until they expire.</p>
                <a tabIndex={0} href={'/account-delete/done' + query} className="text-primary underline">Review connected apps and next steps</a>
            </SectionCard>
        );
    }

    return (
        <>
            {children}
            <SectionCard title="Confirm">
                <form onSubmit={handleSubmit} className="space-y-4">
                    {error && (
                        <Alert variant="danger">
                            <AlertTitle>Check your deletion request</AlertTitle>
                            <AlertDescription>{error} <a tabIndex={0} href="/support" className="underline">Contact support</a> if you need help.</AlertDescription>
                        </Alert>
                    )}
                    <div className="space-y-2">
                        <Label htmlFor="account-delete-confirmation">
                            Type {ACCOUNT_DELETE_CONFIRMATION} to confirm
                        </Label>
                        <Input
                            id="account-delete-confirmation"
                            value={confirmation}
                            onChange={event => setConfirmation(event.target.value)}
                            disabled={isDeleting}
                            autoComplete="off"
                            autoCapitalize="characters"
                            spellCheck={false}
                            className="font-mono"
                        />
                    </div>
                    <div className="flex flex-col gap-3 sm:flex-row sm:justify-end">
                        {/* A plain link: the cancel route records telemetry, so it must not be prefetched. */}
                        <a tabIndex={0} href="/account-delete/cancel" className="sm:order-first">
                            <Button renderAs="span" variant="outline" className="w-full">Cancel</Button>
                        </a>
                        <Button
                            type="submit"
                            variant="danger"
                            disabled={confirmation !== ACCOUNT_DELETE_CONFIRMATION || isDeleting}
                        >
                            {isDeleting ? 'Deleting Account' : 'Permanently Delete Account'}
                        </Button>
                    </div>
                </form>
            </SectionCard>
        </>
    );
}

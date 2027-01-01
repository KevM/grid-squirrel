'use client';

import { Suspense, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';

import { PageBreadcrumbs } from '@/components/PageBreadcrumbs';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/Alert';
import { ErrorPanel, LoadingPanel } from '@/components/ui/AsyncState';
import { Button } from '@/components/ui/Button';
import { Select, Label } from '@/components/ui/Form';
import { PageHeader } from '@/components/ui/PageHeader';
import { PageShell } from '@/components/ui/PageShell';
import { SectionCard } from '@/components/ui/SectionCard';
import { TRMNL_ADD_PLUGIN_URL } from '@/features/trmnl/domain/trmnl-plugin-url';

function trustedCallback(value: string): boolean {
    // Require an absolute HTTPS URL. A browser can resolve "https:host" relative to this page.
    if (!/^https:\/\//i.test(value)) return false;
    try {
        const url = new URL(value);
        return url.protocol === 'https:' && url.origin === 'https://trmnl.com' && !url.username && !url.password;
    } catch {
        return false;
    }
}

function InstallContent() {
    const searchParams = useSearchParams();
    const code = searchParams.get('code');
    const installationCallbackUrl = searchParams.get('installation_callback_url');
    if (!code?.trim() || (installationCallbackUrl !== null && !trustedCallback(installationCallbackUrl))) {
        return (
            <PageShell maxWidth="md" className="pt-10">
                <ErrorPanel title="Invalid TRMNL link" message="Start a new installation from your TRMNL account." />
            </PageShell>
        );
    }

    // detailed_install_url has the uuid in it usually, but we also look for uuid or installation_uuid
    let installationUuid = searchParams.get('installation_uuid') || searchParams.get('uuid');

    // Fallback: extract from callback URL if present
    if (!installationUuid && installationCallbackUrl) {
        const match = installationCallbackUrl.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
        if (match) {
            installationUuid = match[0];
        }
    }

    return <ConfirmInstallation key={searchParams.toString()} code={code}
        installationCallbackUrl={installationCallbackUrl} installationUuid={installationUuid} />;
}

function ConfirmInstallation({ code, installationCallbackUrl, installationUuid }: {
    code: string;
    installationCallbackUrl: string | null;
    installationUuid: string | null;
}) {
    const [sites, setSites] = useState<{ id: string, name: string }[]>([]);
    const [selectedSite, setSelectedSite] = useState('');
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');

    const submitting = useRef(false);
    const [status, setStatus] = useState<'idle' | 'connecting' | 'complete'>('idle');
    const connecting = status === 'connecting';
    const homeName = sites.find(site => site.id === selectedSite)?.name || 'your home';

    const performSetup = async () => {
        // Guard repeated clicks before React renders the disabled controls.
        if (submitting.current || !selectedSite) return;
        submitting.current = true;
        setStatus('connecting');
        setError('');
        const pluginSettingId = installationCallbackUrl?.match(/\/plugin_settings\/(\d+)/)?.[1] ?? null;
        try {
            const res = await fetch('/api/trmnl/setup', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                credentials: 'include',
                body: JSON.stringify({
                    code,
                    site_id: selectedSite,
                    uuid: installationUuid,
                    plugin_setting_id: pluginSettingId,
                }),
            });

            if (!res.ok) throw new Error(await res.text());

            // Redirect back to Trmnl
            if (installationCallbackUrl) {
                window.location.assign(installationCallbackUrl);
            } else {
                setStatus('complete');
            }
        } catch {
            submitting.current = false;
            setError('Couldn’t connect to TRMNL. Try again.');
            setLoading(false);
            setStatus('idle');
        }
    };

    // Loading an installation link must never grant a display access to a home.
    useEffect(() => {
        fetch('/api/sites', { credentials: 'include' })
            .then(async res => {
                if (res.status === 401) {
                    // Construct callback URL with all current parameters
                    const currentSearch = window.location.search;
                    const callbackUrl = encodeURIComponent(`/trmnl/install${currentSearch}`);
                    // OAuth starts in a route handler; use document navigation to avoid RSC retries.
                    // eslint-disable-next-line @next/next/no-location-assign-relative-destination
                    window.location.assign(`/login?callback=${callbackUrl}`);
                    return null;
                }
                if (!res.ok) throw new Error('Failed to load sites');
                const sites = await res.json();
                if (!Array.isArray(sites) || !sites.every(site =>
                    typeof site?.id === 'string' && site.id && typeof site.name === 'string'
                )) throw new Error('Invalid sites response');
                return sites;
            })
            .then(data => {
                if (!data) return; // Handled redirect or error

                setSites(data);
                setSelectedSite(data[0]?.id ?? '');
                setLoading(false);
            })
            .catch(() => {
                setError('Failed to load sites');
                setLoading(false);
            });
    }, []);

    if (status === 'complete') {
        return (
            <PageShell maxWidth="md" className="pt-10">
                <Alert variant="success">Setup complete. You can close this window.</Alert>
            </PageShell>
        );
    }

    if (loading) {
        return (
            <PageShell maxWidth="md" className="pt-10">
                <LoadingPanel title="Loading homes…" />
            </PageShell>
        );
    }

    if (error && sites.length === 0) {
        return (
            <PageShell maxWidth="md" className="pt-10">
                <ErrorPanel title="Error" message={error} />
            </PageShell>
        );
    }

    return (
        <PageShell maxWidth="2xl" className="space-y-6">
            <PageBreadcrumbs items={[
                { label: 'Install' },
            ]} />

            <PageHeader title="Connect to TRMNL" titleTag="h1" density="compact" />

            <SectionCard>
                {sites.length > 1 ? (
                    <div className="mb-6 space-y-2">
                        <Label htmlFor="trmnl-site-select">Choose a home</Label>
                        <Select
                            id="trmnl-site-select"
                            disabled={connecting}
                            value={selectedSite}
                            onChange={(e) => setSelectedSite(e.target.value)}
                        >
                            {sites.map((site) => (
                                <option key={site.id} value={site.id}>{site.name}</option>
                            ))}
                        </Select>
                    </div>
                ) : sites.length === 0 ? (
                    <div className="mb-6">
                        <Alert variant="warning">
                            <AlertTitle>No Energy Sites Found</AlertTitle>
                            <AlertDescription>
                                We couldn&apos;t find any compatible energy sites associated with your account.
                            </AlertDescription>
                        </Alert>
                    </div>
                ) : null}

                {selectedSite && (
                    <Alert variant="warning" className="mb-4">
                        <AlertTitle>Share energy data from {homeName} with this TRMNL display?</AlertTitle>
                        <AlertDescription>
                            Only connect if you started this installation in your own TRMNL account.
                            If someone sent you this link, close this page.
                        </AlertDescription>
                    </Alert>
                )}

                {error && <Alert variant="danger" className="mb-4">{error}</Alert>}
                <div className="flex flex-col gap-4 sm:flex-row">
                    <Button
                        onClick={performSetup}
                        disabled={connecting || !selectedSite}
                        className="flex-1"
                    >
                        {connecting ? `Connecting to ${homeName}…` : 'Connect'}
                    </Button>

                    <a
                        tabIndex={0}
                        href={TRMNL_ADD_PLUGIN_URL}
                        target="_blank"
                        rel="noreferrer"
                        className="flex-1"
                    >
                        <Button renderAs="span" variant="secondary" className="w-full">
                            Back to TRMNL
                        </Button>
                    </a>
                </div>
            </SectionCard>
        </PageShell>
    );
}

export default function Page() {
    return (
        <Suspense fallback={(
            <PageShell maxWidth="md" className="pt-10">
                <LoadingPanel title="Loading..." />
            </PageShell>
        )}>
            <InstallContent />
        </Suspense>
    );
}

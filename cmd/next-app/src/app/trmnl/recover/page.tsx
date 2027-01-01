import Link from 'next/link';
import { redirect } from 'next/navigation';
import { Button } from '@/components/ui/Button';
import { PageShell } from '@/components/ui/PageShell';
import { SectionCard } from '@/components/ui/SectionCard';
import { getAuthorizedSites, getCurrentUser } from '@/lib/auth-checks';
import { siteSettingsHref } from '@/lib/site-settings';
import { TRMNL_ADD_PLUGIN_URL } from '@/features/trmnl/domain/trmnl-plugin-url';

export default async function RecoverDisplay() {
    if (!await getCurrentUser()) redirect('/continue?to=%2Ftrmnl%2Frecover');

    // The QR proves no ownership. Only offer homes eligible for a new installation.
    const sites = await getAuthorizedSites();
    const needsHome = sites.length === 0;
    return (
        <PageShell maxWidth="xl" fullHeight={false}>
            <SectionCard title="Restore your TRMNL display">
                <div className="space-y-5">
                    {needsHome ? (
                        <p>We couldn’t find a home you can connect to this display. Sign in to Tesla with access to your Powerwall, then come back here to reinstall the Grid Squirrel plugin.</p>
                    ) : (
                        <>
                            <p>Check Screens in Connections first. If your display is still listed, open it there. Make sure you’re signed in with the account that installed the plugin.</p>
                            <div className="flex flex-wrap gap-2">
                                {sites.map(site => (
                                    <Link key={site.id} tabIndex={0} href={siteSettingsHref(site.id, 'connections')}>
                                        <Button renderAs="span" variant="outline">{site.name} · Connections</Button>
                                    </Link>
                                ))}
                            </div>
                            <h2 className="font-semibold">If your display is missing</h2>
                            <ol className="list-decimal space-y-2 pl-5">
                                <li>In your TRMNL account, remove the old Grid Squirrel plugin for this display if it’s still there.</li>
                                <li>Install the plugin again, choose the home to show and select Connect.</li>
                                <li>Allow up to 15 minutes for the display to refresh.</li>
                            </ol>
                            <a className="inline-block" tabIndex={0} rel="noreferrer" href={TRMNL_ADD_PLUGIN_URL}>
                                <Button renderAs="span">Install Grid Squirrel in TRMNL</Button>
                            </a>
                            <p>Missing your home or getting old readings?</p>
                        </>
                    )}
                    <a className="inline-block" tabIndex={0} href="/login?callback=%2Ftrmnl%2Frecover">
                        <Button renderAs="span" variant={needsHome ? 'primary' : 'outline'}>Reconnect Tesla</Button>
                    </a>
                    {needsHome && (
                        <p>If you already reconnected, check that you used the right account or <Link tabIndex={0} className="underline" href="/support">get help</Link>.</p>
                    )}
                </div>
            </SectionCard>
        </PageShell>
    );
}

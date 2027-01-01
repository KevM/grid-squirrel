import Link from 'next/link';
import { TimezoneDisplayForm } from '@/features/settings/components/TimezoneDisplayForm';
import { SankeyRendererForm } from '@/features/settings/components/SankeyRendererForm';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/Card';
import { H2 } from '@/components/ui/Typography';
import { DEFAULT_RENDERER_ID } from '@/lib/sankey/renderers/registry';
import { TESLA_SETTINGS_PATH, SITE_SETTINGS_SECTIONS, siteSettingsHref, type SiteSettingsSection } from '@/lib/site-settings';
import type { HistoryAccess } from '@/features/full-history/contracts/history-access-contract';
import { FullHistoryNote } from '@/features/full-history/components/FullHistoryNote';
import type { TrmnlDevice } from '@/features/trmnl/contracts/devices';
import type { SiteTariffsTimelineResponse } from '@/features/rate-plans/contracts/tariff-contract';
import { BatterySaverQuickLink } from '@/features/battery-saver/components/BatterySaverQuickLink';
import { BillingSettings } from './BillingSettings';
import { Connections } from '@/features/connections/components/Connections';
import { EvCalendarSettings } from '@/features/ev-calendar/components/EvCalendarSettings';
import { SolarAnalysisPanels } from '@/features/solar/components/SolarAnalysisPanels';
import { SystemCostsEditor } from '@/features/solar/components/SystemCostsEditor';
import { SolarSystemCard } from '@/features/solar/components/SolarSystemCard';
import { TrmnlSettings } from '@/features/trmnl/components/TrmnlSettings';

interface SettingsSite {
    id: string;
    timezone: string;
    timezone_display_mode?: 'SITE' | 'BROWSER';
    sankey_renderer?: string;
    billing_start_day: number;
}

interface SettingsViewProps {
    site: SettingsSite;
    showTesla: boolean;
    section: SiteSettingsSection | null;
    date?: string;
    devices: TrmnlDevice[];
    memberEmails: string[];
    tariffTimeline?: SiteTariffsTimelineResponse | null;
    historyAccess: HistoryAccess | null;
    /** The site's install day (site-local YYYY-MM-DD). */
    installed: string;
}

function DisplaySettings({ site }: { site: SettingsSite }) {
    return (
        <Card>
            <CardContent className="space-y-6 pt-6">
                <TimezoneDisplayForm siteId={site.id} initialMode={site.timezone_display_mode || 'SITE'} />
                <SankeyRendererForm
                    siteId={site.id}
                    initialRenderer={site.sankey_renderer || DEFAULT_RENDERER_ID}
                    options={[{ id: 'direct', label: 'Direct (multi-color)' }]}
                />
            </CardContent>
        </Card>
    );
}

function PeopleSettings({ emails }: { emails: string[] }) {
    return (
        <Card>
            <CardHeader>
                <CardTitle>People with Access</CardTitle>
                <CardDescription>
                    Tesla manages access to this Powerwall. Everyone listed can view this site’s shared history and settings.
                </CardDescription>
            </CardHeader>
            <CardContent>
                {emails.length > 0 ? (
                    <ul className="space-y-2" aria-label="People with access">
                        {emails.map((email, index) => (
                            <li key={index} className="wrap-anywhere text-sm text-gray-700 dark:text-gray-200">{email}</li>
                        ))}
                    </ul>
                ) : (
                    <p className="text-sm text-gray-700 dark:text-gray-200">No people are listed for this home.</p>
                )}
            </CardContent>
        </Card>
    );
}

function SettingsPanel({ site, showTesla, section, devices, memberEmails, tariffTimeline, historyAccess, installed }: SettingsViewProps) {
    switch (section) {
        case 'billing':
            return <BillingSettings key={site.id} siteId={site.id} billingDay={site.billing_start_day || 1} tariffTimeline={tariffTimeline ?? null} />;
        case 'solar-system':
            return <div key={site.id} className="space-y-4">
                <SolarSystemCard siteId={site.id} />
                <SolarAnalysisPanels siteId={site.id} timeZone={site.timezone} surface="solar"
                    freshAfter={historyAccess?.completedAt ?? null}
                    historyNote={<FullHistoryNote siteId={site.id} access={historyAccess} installed={installed} />} />
                <SystemCostsEditor siteId={site.id} timeZone={site.timezone} />
            </div>;
        case 'full-history':
            return <FullHistoryNote siteId={site.id} access={historyAccess} installed={installed} withReason />;
        case 'display':
            return <DisplaySettings key={site.id} site={site} />;
        case 'people':
            return <PeopleSettings emails={memberEmails} />;
        case 'connections':
            return (
                <div className="space-y-6">
                    {showTesla && (
                        <Card>
                            <CardHeader><CardTitle>Energy Systems</CardTitle></CardHeader>
                            <CardContent>
                                <Link tabIndex={0} href={TESLA_SETTINGS_PATH} prefetch={false} className="text-sm font-medium text-primary underline underline-offset-4">
                                    Tesla Powerwall
                                </Link>
                            </CardContent>
                        </Card>
                    )}
                    <TrmnlSettings key={`displays-${site.id}`} siteId={site.id} devices={devices} />
                    <Connections siteId={site.id} />
                </div>
            );
        case 'ev-calendars':
            return <EvCalendarSettings key={site.id} siteId={site.id} />;
        case 'battery-saver':
            return <BatterySaverQuickLink siteId={site.id} />;
        case null:
            return null;
    }
}

export function SettingsView(props: SettingsViewProps) {
    const { site, section, date } = props;
    const selected = SITE_SETTINGS_SECTIONS.find(item => item.id === section);
    return (
        <div className="mx-auto w-full max-w-4xl space-y-6">
            {selected && (
                <Link tabIndex={0} href={siteSettingsHref(site.id, undefined, date)} className="inline-flex min-h-11 items-center text-sm font-medium text-blue-700 sm:min-h-0 hover:underline dark:text-blue-300">
                    Back to Site Settings
                </Link>
            )}
            <H2>{selected?.title ?? 'Site Settings'}</H2>
            {selected ? <SettingsPanel {...props} /> : (
                <nav aria-label="Site settings">
                    <ul className="divide-y divide-gray-200 rounded-lg border border-gray-200 dark:divide-slate-700 dark:border-slate-700">
                        {SITE_SETTINGS_SECTIONS.map(item => (
                            <li key={item.id}>
                                <Link tabIndex={0}
                                    href={siteSettingsHref(site.id, item.id, date)}
                                    prefetch={false}
                                    className="flex items-center justify-between gap-4 rounded-md px-4 py-3 hover:bg-gray-50 focus-visible:outline-2 focus-visible:outline-blue-500 dark:hover:bg-slate-800"
                                >
                                    <span>
                                        <span className="block font-medium">{item.title}</span>
                                        <span className="block text-sm text-gray-600 dark:text-gray-300">{item.id === 'connections' && !props.showTesla ? 'Displays, apps and data' : item.description}</span>
                                    </span>
                                    <span aria-hidden="true">›</span>
                                </Link>
                            </li>
                        ))}
                    </ul>
                </nav>
            )}
        </div>
    );
}

import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({
    useParams: () => ({}),
    usePathname: () => '/products',
    useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
    useSearchParams: () => new URLSearchParams(),
}));
vi.mock('@/components/ui/Toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/features/settings/actions/site-preferences', () => ({
    updateBillingStartDay: vi.fn(),
    updateSankeyRenderer: vi.fn(),
    updateTimezoneDisplayMode: vi.fn(),
}));

import { BillDateNav } from '@/features/billing/components/BillDateNav';
import { BillingStartDayForm } from '@/features/settings/components/BillingStartDayForm';
import { AccountDeleteForm } from '@/features/account-deletion/components/AccountDeleteForm';
import { Footer } from './Footer';
import { CodeField } from './auth/CodeField';
import { EmailLinkConfirm } from './auth/EmailLinkConfirm';
import { EmailSignInForm } from './auth/EmailSignInForm';
import { PasskeyList } from './auth/PasskeyList';
import { PasskeyOffer } from './auth/PasskeyOffer';
import { Connections } from '@/features/connections/components/Connections';
import { Checkbox } from './ui/Form';
import { Markdown } from './ui/Markdown';
import { Breadcrumbs } from './Breadcrumbs';
import { GlobalHeader } from '@/features/header/components/GlobalHeader';
import { LiveStatsShell } from '@/features/header/components/HeaderLiveStats';
import { LoginAnnouncement } from '@/features/announcements/components/LoginAnnouncement';
import NILMChart from '@/features/history/components/NILMChart';
import { SankeyRendererForm } from '@/features/settings/components/SankeyRendererForm';
import { SiteSetup } from '@/features/dashboard/components/SiteSetup';
import { TimezoneDisplayForm } from '@/features/settings/components/TimezoneDisplayForm';
import { ConfirmHoldModal } from '@/features/battery-saver/components/ConfirmHoldModal';
import { RunLoadNowWidget } from '@/features/load-planning/components/RunLoadNowWidget';
import { SankeyCard } from '@/features/live/components/SankeyCard';
import { ScreenCard } from '@/features/trmnl/components/ScreenCard';
import { TrmnlLivePreview } from '@/features/trmnl/components/TrmnlLivePreview';
import { Alert } from './ui/Alert';
import { Button } from './ui/Button';
import { DateNavigatorButton, DateNavigatorLabel } from './ui/DateNavigator';
import { Table, TableBody, TableHead, TableHeader, TableRow } from './ui/Table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from './ui/Tabs';
import { RatePlanChangeDialog } from '@/features/rate-plans/components/RatePlanChangeDialog';
import { RatePlanReviewPanel } from '@/features/rate-plans/components/RatePlanReviewPanel';
import { TariffList } from '@/features/rate-plans/components/TariffList';
import { TeslaSyncDialog } from '@/features/rate-plans/components/TeslaSyncDialog';
import { backfill, syncPreview, timeline as rateTimeline } from '@/features/rate-plans/components/rate-plan-test-fixtures';
import { createRatePlanClient } from '@/features/rate-plans/components/rate-plan-client';
import { planReserve } from '@/features/battery-saver/domain/battery-hold-rules';

const noop = () => {};
const html = renderToStaticMarkup;

const rateClient = createRatePlanClient('site-1', async () => new Response('{}'));
const rateNow = new Date('2026-11-29T18:00:00Z');
const outsideUs = rateTimeline({ rateCountry: { countryCode: 'CA', source: 'owner', updatedAt: null, eligibility: 'outside_us' } });
const unknownCountry = rateTimeline({ rateCountry: { countryCode: null, source: null, updatedAt: null, eligibility: 'unknown' } });
const rateRequest = { scope: 'actual' as const, candidate: { kind: 'public' as const, label: 'abc' }, effectiveFrom: '2024-03-01', effectiveTo: null };
const rateReview = { phase: 'reviewing' as const, request: rateRequest, preview: backfill, acknowledged: false, verified: false, refreshed: false, applyError: null };
const rateEditors: Array<[string, React.ReactElement]> = [
    ['rate plan timeline', <TariffList key="rt" timeline={rateTimeline()} onRefresh={async () => {}} refreshLoading={false} refreshStatus={null} client={rateClient} now={rateNow} />],
    ['manual rate plan', <RatePlanChangeDialog key="rm" timeline={outsideUs} intent={{ kind: 'change', scope: 'actual' }} client={rateClient} now={rateNow} onClose={noop} onApplied={noop} onTimelineUpdated={noop} />],
    ['fixed comparison plan', <RatePlanChangeDialog key="rf" timeline={outsideUs} intent={{ kind: 'change', scope: 'reference' }} client={rateClient} now={rateNow} onClose={noop} onApplied={noop} onTimelineUpdated={noop} />],
    ['rate plan country', <RatePlanChangeDialog key="rc" timeline={unknownCountry} intent={{ kind: 'change', scope: 'actual' }} client={rateClient} now={rateNow} onClose={noop} onApplied={noop} onTimelineUpdated={noop} />],
    ['rate plan review', <RatePlanReviewPanel key="rr" review={rateReview} request={rateRequest} dispatch={noop} onApply={noop} onEdit={noop} />],
    ['Sync to Tesla', <TeslaSyncDialog key="ts" client={rateClient} currency="USD" onClose={noop} onTimeline={noop} initial={{ phase: 'review', preview: syncPreview, notice: null }} />],
];

/** Form controls with no label, wrapping label or ARIA name. Screen readers announce these as blank. */
function unnamedControls(markup: string): string[] {
    const labelledIds = new Set([...markup.matchAll(/<label[^>]*\sfor="([^"]*)"/g)].map(match => match[1]));
    const unnamed: string[] = [];
    let insideLabel = 0;
    for (const [tag, closing, name] of markup.matchAll(/<(\/?)(label|input|select|textarea)\b[^>]*>/g)) {
        if (name === 'label') {
            insideLabel += closing ? -1 : 1;
            continue;
        }
        if (closing || tag.includes('type="hidden"') || insideLabel > 0) continue;
        const id = /\sid="([^"]*)"/.exec(tag)?.[1];
        if (/aria-label(ledby)?="[^"]+"/.test(tag) || (id && labelledIds.has(id))) continue;
        unnamed.push(tag);
    }
    return unnamed;
}

/**
 * Controls Safari leaves out of the Tab order unless they carry an explicit tabindex:
 * links, buttons, and checkbox, radio, range, file and button inputs.
 */
function skippedBySafari(markup: string): string[] {
    return [...markup.matchAll(/<(a|button|input)\b[^>]*>/g)]
        .filter(([tag, name]) => name !== 'input' || /type="(button|submit|reset|checkbox|radio|range|file)"/.test(tag))
        .map(([tag]) => tag)
        .filter(tag => !/\stabindex="-?\d+"/i.test(tag));
}

describe('form controls have names', () => {
    it.each([
        ['billing start day', <BillingStartDayForm key="a" siteId="1" initialDay={1} />],
        ['sign-in email', <EmailSignInForm key="sa" />],
        ['passkey offer', <PasskeyOffer key="po" next="/account" />],
        ['passkey list', <PasskeyList key="pl" initialPasskeys={[{ id: 'p', createdAt: '2026-11-02T12:00:00.000Z', lastUsedAt: null }]} />],
        ['timezone display', <TimezoneDisplayForm key="b" siteId="1" initialMode="SITE" />],
        ['Sankey style', <SankeyRendererForm key="c" siteId="1" initialRenderer="direct" options={[{ id: 'direct', label: 'Direct' }]} />],
        ['site setup', <SiteSetup key="d" siteId="1" />],
        ['Battery Saver', <ConfirmHoldModal key="f" soc={90} plan={planReserve(90)!} onConfirm={noop} onClose={noop} />],
        ['bill date', <BillDateNav timeZone="UTC" key="g" siteId="1" billingDay={1} prevDateStr="2026-10-01" nextDateStr="2026-12-01" isCurrentPeriod={false} dateRangeLabel="Nov 1" currentMonthVal="2026-11" fullBillDateStr="2026-11-01" />],
        ...rateEditors,
    ])('%s', (_name, element) => {
        expect(unnamedControls(html(element))).toEqual([]);
    });

    it('groups the timezone radios under their question', () => {
        const markup = html(<TimezoneDisplayForm siteId="1" initialMode="SITE" />);
        expect(markup).toMatch(/<fieldset[^>]*>\s*<legend[^>]*>Timezone Display Mode/);
    });
});

describe('everything stays in the tab order', () => {
    it.each([
        ['integration token form', <Connections key="a" siteId="1" />],
        ['header', <GlobalHeader key="b" />],
        ['Battery Saver', <ConfirmHoldModal key="c" soc={90} plan={planReserve(90)!} onConfirm={noop} onClose={noop} />],
        ['timezone radios', <TimezoneDisplayForm key="d" siteId="1" initialMode="SITE" />],
        ['load size slider', <RunLoadNowWidget key="e" periods={[{ name: 'OFF_PEAK', marginalCost: 0.1, basis: 'buy', cycleNetExportKwh: 0, isActive: true, nextStartPhrase: null, buyRate: 0.1, sellRate: 0.05 } as never]} />],
        ['TRMNL checkbox', <Checkbox key="f" aria-label="Grid" />],
        ['Markdown links', <Markdown key="g">[docs](https://example.com)</Markdown>],
        ['footer', <Footer key="h" />],
        ['sign-in email', <EmailSignInForm key="sa2" passkeysAvailable />],
        ['passkey offer', <PasskeyOffer key="po2" next="/account" />],
        ['passkey list', <PasskeyList key="pl2" initialPasskeys={[{ id: 'p', createdAt: '2026-11-02T12:00:00.000Z', lastUsedAt: null }]} />],
        ['account deletion', <AccountDeleteForm key="c" />],
        ['sign-in code', <CodeField key="sc" label="Sign-in code" onComplete={noop} />],
        ['sign-in link', <EmailLinkConfirm key="sl2" challengeId="c" token="t" />],
        ...rateEditors,
    ])('Safari tabs to every control in the %s', (_name, element) => {
        expect(skippedBySafari(html(element))).toEqual([]);
    });

    // A radio group is one Tab stop, and Safari counts unnamed radios as one group,
    // so each radio needs a name of its own.
    it.each([
        ['Battery Saver', <ConfirmHoldModal key="a" soc={90} plan={planReserve(90)!} onConfirm={noop} onClose={noop} />, 4],
        ['timezone', <TimezoneDisplayForm key="b" siteId="1" initialMode="SITE" />, 2],
        ['rate plan end and method', <RatePlanChangeDialog key="d" timeline={outsideUs} intent={{ kind: 'change', scope: 'actual' }} client={rateClient} now={rateNow} onClose={noop} onApplied={noop} onTimelineUpdated={noop} />, 4],
    ])('Tab reaches every %s radio', (_name, element, count) => {
        const radios = html(element).match(/<input[^>]*type="radio"[^>]*>/g) ?? [];
        expect(radios).toHaveLength(count);
        const names = radios.map(radio => /\sname="([^"]+)"/.exec(radio)?.[1]);
        expect(names).not.toContain(undefined);
        expect(new Set(names).size).toBe(count);
    });

    it('keeps an unavailable Button focusable', () => {
        const markup = html(<Button disabled>Save</Button>);
        expect(markup).toContain('aria-disabled="true"');
        expect(markup).not.toMatch(/\sdisabled=""/);
    });

    it('keeps fields focusable while they save', () => {
        const markup = html(<SankeyRendererForm siteId="1" initialRenderer="direct" options={[{ id: 'direct', label: 'Direct' }]} />);
        expect(markup).not.toMatch(/\sdisabled=""/);
    });

    it('names the date arrows, including an unavailable one', () => {
        expect(html(<DateNavigatorButton direction="prev" onClick={noop} />)).toContain('aria-label="Previous"');
        const next = html(<DateNavigatorButton direction="next" disabled />);
        expect(next).toContain('aria-label="Next"');
        expect(next).toContain('aria-disabled="true"');
    });

    it('makes a clickable date label a button', () => {
        expect(html(<DateNavigatorLabel onClick={noop}>Nov 1</DateNavigatorLabel>)).toMatch(/^<button [^>]*type="button"/);
        expect(html(<DateNavigatorLabel>Nov 1</DateNavigatorLabel>)).toMatch(/^<div/);
    });

    it('shows chart series toggles as pressable buttons', () => {
        const markup = html(<NILMChart data={[{ timestamp: new Date('2026-11-27T00:00:00Z').toISOString(), powerWatts: 1 }]} siteTimezone="UTC" displayMode="SITE" />);
        for (const series of ['Home', 'Solar', 'Battery', 'Grid']) {
            expect(markup).toMatch(new RegExp(`<button [^>]*type="button" aria-pressed="true"[^>]*>(?:(?!</button>).)*${series}`));
        }
    });

    it('links the header live stats to the live page', () => {
        const markup = html(<LiveStatsShell href="/site/1/live" isExpanded={false} setIsExpanded={noop} shellRef={{ current: null }}>Live</LiveStatsShell>);
        expect(markup).toMatch(/^<a [^>]*href="\/site\/1\/live"/);
    });

    it('does not nest TRMNL screen actions inside another button, and reorders without dragging', () => {
        const markup = html(
            <ScreenCard label="Screen 2" isEditing={false} isDragging={false} canDelete canMoveUp canMoveDown={false}
                onEdit={noop} onSelect={noop} onDelete={noop} onMove={noop} onDragStart={noop} onDragEnd={noop} onDragOver={noop} onDrop={noop}>
                preview
            </ScreenCard>,
        );
        expect(markup).not.toContain('role="button"');
        expect(markup).toContain('aria-label="Move Screen 2 up"');
        expect(markup).toContain('aria-label="Move Screen 2 down"');
        expect(markup).toContain('aria-label="Edit Screen 2"');
        expect(markup).toContain('aria-label="Delete Screen 2"');
    });

    it('leaves the preview frame out of the tab order', () => {
        const markup = html(<TrmnlLivePreview previewHtml="<p>x</p>" previewError="" previewLoading={false} hasSource />);
        expect(markup).toMatch(/<iframe[^>]*tabindex="-1"/i);
    });
});

describe('state is announced, not only colored', () => {
    it('marks the chosen toggle', () => {
        expect(html(<SankeyCard snapshotSvg="" cumulativeSvg="" />)).toContain('aria-pressed="true"');
        expect(html(<RunLoadNowWidget periods={[{ name: 'OFF_PEAK', marginalCost: 0.1, basis: 'buy', cycleNetExportKwh: 0, isActive: true, nextStartPhrase: null, buyRate: 0.1, sellRate: 0.05 } as never]} />)).toContain('aria-pressed="true"');
        expect(html(<ConfirmHoldModal soc={90} plan={planReserve(90)!} onConfirm={noop} onClose={noop} />)).toContain('type="radio"');
    });

    it('only interrupts for danger alerts', () => {
        expect(html(<Alert variant="danger">x</Alert>)).toContain('role="alert"');
        expect(html(<Alert>x</Alert>)).toContain('role="status"');
    });

    it('ties a tab panel to its tab', () => {
        const markup = html(
            <Tabs value="a" onValueChange={noop}>
                <TabsList><TabsTrigger value="a">A</TabsTrigger></TabsList>
                <TabsContent value="a">panel</TabsContent>
            </Tabs>,
        );
        const tabId = /role="tab"[^>]*id="([^"]+)"|id="([^"]+)"[^>]*role="tab"/.exec(markup);
        expect(tabId).not.toBeNull();
        expect(markup).toContain(`aria-labelledby="${tabId?.[1] ?? tabId?.[2]}"`);
    });
});

describe('tables', () => {
    it('names each keyboard-scrollable region from its own table caption', () => {
        const markup = html(<>
            <Table caption="Daily usage">
                <TableHeader><TableRow><TableHead>Rate period</TableHead></TableRow></TableHeader>
                <TableBody><TableRow><TableHead scope="row">Peak</TableHead></TableRow></TableBody>
            </Table>
            <Table caption="Billing history" captionClassName="text-left" />
        </>);
        const ids = [...markup.matchAll(/role="region" tabindex="0" aria-labelledby="([^"]+)"/g)]
            .map(match => match[1]);

        expect(new Set(ids).size).toBe(2);
        expect(markup).toContain(`<caption id="${ids[0]}" class="sr-only">Daily usage</caption>`);
        expect(markup).toContain(`<caption id="${ids[1]}" class="text-left">Billing history</caption>`);
        expect(markup).toMatch(/<th scope="col"[^>]*>Rate period<\/th>/);
        expect(markup).toMatch(/<th scope="row"[^>]*>Peak<\/th>/);
    });
});

describe('dialogs and navigation', () => {
    it.each([
        ['Battery Saver', <ConfirmHoldModal key="a" soc={90} plan={planReserve(90)!} onConfirm={noop} onClose={noop} />],
        ['site setup', <SiteSetup key="c" siteId="1" />],
    ])('%s is a named dialog', (_name, element) => {
        const markup = html(element);
        const labelledBy = /<dialog[^>]*aria-labelledby="([^"]+)"/.exec(markup)?.[1];
        expect(labelledBy).toBeTruthy();
        expect(markup).toContain(`id="${labelledBy}"`);
    });

    it('names the announcement disclosure and keeps it in the tab order', () => {
        const date = new Date();
        const markup = html(<LoginAnnouncement announcement={{ id: '1', title: 'Changes', content: 'News', created_at: date, updated_at: date }} />);
        expect(markup).toMatch(/<summary tabIndex="0"[^>]*>Latest update · Changes<\/summary>/i);
    });

    it('offers a skip link first and names the header links', () => {
        const markup = html(<GlobalHeader />);
        expect(markup.indexOf('href="#main-content"')).toBeGreaterThan(-1);
        expect(markup.indexOf('href="#main-content"')).toBeLessThan(markup.indexOf('href="/"'));
        expect(markup).toContain('aria-label="Grid Squirrel home"');
        expect(markup).toContain('Grid Squirrel');
        expect(markup).not.toContain('Powerwall Usage');
        expect(markup).toContain('aria-label="Account"');
    });

    it('marks the current breadcrumb', () => {
        expect(html(<Breadcrumbs items={[{ label: 'Home', href: '/' }, { label: 'Live' }]} />)).toContain('aria-current="page"');
    });
});

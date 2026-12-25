import type { Metadata } from 'next';
import Link from 'next/link';
import { accountsSignInEnabled } from '@/lib/accounts/accounts-flag';
import QRCode from 'qrcode';

import { PhoneFrame } from '@/components/phone-frame';
import { Button } from '@/components/ui/Button';
import { RedirectBanner } from '@/components/brand/RedirectBanner';
import { PageShell } from '@/components/ui/PageShell';
import { SectionCard } from '@/components/ui/SectionCard';
import { TESTFLIGHT_APP_STORE_URL, TESTFLIGHT_JOIN_URL } from '@/lib/ios-beta';
import { socialMetadata } from '@/lib/social-metadata';
import { BRAND_NAME, SUPPORT_EMAIL } from '@/lib/brand';

const DESCRIPTION =
    'Join the Grid Squirrel beta for iPhone and iPad on TestFlight. See live power, track your bill and find the cheapest time to start a job.';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
    title: `iPhone App Beta | ${BRAND_NAME}`,
    description: DESCRIPTION,
    alternates: { canonical: '/ios' },
    ...socialMetadata({
        title: 'iPhone app beta',
        description: DESCRIPTION,
        hero: { url: '/og/ios', alt: 'The Grid Squirrel iPhone app: live power, the bill so far and Smart Shift' },
    }),
};

interface Screenshot {
    src: string;
    alt: string;
    title: string;
    caption: string;
}

const SCREENSHOTS: Screenshot[] = [
    {
        src: '/ios/home.png',
        alt: 'The Grid Squirrel Home screen showing live solar, Home, grid and Powerwall power, and today’s energy totals',
        title: 'Live power',
        caption: 'Check how much power your home is using and where it’s coming from.',
    },
    {
        src: '/ios/bill.png',
        alt: 'The Grid Squirrel Current Bill screen showing the bill so far, an estimate for the end of the billing cycle and an outlook by rate period',
        title: 'Your bill, so far',
        caption: 'Track spending by rate period and see your estimated bill for this cycle.',
    },
    {
        src: '/ios/smart-shift.png',
        alt: 'The Smart Shift screen for Family SUV showing a 45% battery charging to 80%, recommending plugging in at 4:22 PM to save about $6.12, with a chart of the battery through the week and a map of upcoming trips',
        title: 'Smart Shift',
        caption: 'Compare the cost of charging your car now with waiting until the cheapest time.',
    },
];

const EXTRAS: { title: string; body: string }[] = [
    {
        title: 'Battery Saver',
        body: 'Keeps a big job, like charging the car, from running down your Powerwall.',
    },
    {
        title: 'Widgets and Live Activities',
        body: 'Today’s energy on your Home Screen, and Battery Saver on your Lock Screen while it runs.',
    },
    {
        title: 'Control Center',
        body: 'Turn Battery Saver on or off without opening the app.',
    },
    {
        title: 'iPhone and iPad',
        body: 'Runs on iOS and iPadOS 18 or later.',
    },
];

async function makeJoinQrSvg(): Promise<string> {
    return QRCode.toString(TESTFLIGHT_JOIN_URL, {
        type: 'svg',
        margin: 1,
        errorCorrectionLevel: 'M',
        color: { dark: '#000000', light: '#ffffff' },
    });
}

function JoinButton() {
    return (
        <a tabIndex={0} href={TESTFLIGHT_JOIN_URL} target="_blank" rel="noopener noreferrer">
            <Button renderAs="span" size="lg" className="whitespace-nowrap">
                Join the Beta on TestFlight
            </Button>
        </a>
    );
}

export default async function IosPage() {
    const qrSvg = await makeJoinQrSvg();

    return (
        <>
        <RedirectBanner />
        <PageShell maxWidth="xl" padding="relaxed" fullHeight={false}>
            <div className="space-y-16">
                <section className="grid items-center gap-10 lg:grid-cols-[3fr_2fr]">
                    <div className="space-y-6">
                        <div className="text-xs font-semibold uppercase tracking-wide text-gray-500 dark:text-gray-400">
                            Now in beta
                        </div>
                        <h1 className="text-4xl font-bold tracking-tight text-primary sm:text-5xl">
                            App for iPhone and iPad
                        </h1>
                        <p className="max-w-xl text-lg text-gray-700 dark:text-gray-300">
                            Check today’s solar production on your Home Screen. Start Battery Saver from Control Center
                            and follow it on your Lock Screen.
                        </p>
                        <div className="flex flex-col items-start gap-3">
                            <JoinButton />
                            <span className="text-sm text-gray-500 dark:text-gray-400">
                                Free now and after the beta
                            </span>
                        </div>
                    </div>
                    <PhoneFrame
                        src="/ios/home.png"
                        alt="The Grid Squirrel Home screen showing live solar, Home, grid and Powerwall power, and today’s energy totals"
                        priority
                    />
                </section>

                <section aria-labelledby="ios-features" className="space-y-8">
                    <h2 id="ios-features" className="text-2xl font-bold text-gray-900 dark:text-gray-100">
                        What’s in the app
                    </h2>
                    <div className="grid gap-10 sm:grid-cols-2 lg:grid-cols-3">
                        {SCREENSHOTS.map((shot) => (
                            <figure key={shot.src} className="space-y-4">
                                <PhoneFrame src={shot.src} alt={shot.alt} />
                                <figcaption className="space-y-1 text-center">
                                    <div className="font-semibold text-gray-900 dark:text-gray-100">{shot.title}</div>
                                    <p className="text-sm text-gray-600 dark:text-gray-400">{shot.caption}</p>
                                </figcaption>
                            </figure>
                        ))}
                    </div>
                    <dl className="grid gap-4 sm:grid-cols-2">
                        {EXTRAS.map((extra) => (
                            <div
                                key={extra.title}
                                className="rounded-xl border border-gray-200 bg-bg-base p-4 dark:border-gray-700"
                            >
                                <dt className="font-semibold text-gray-900 dark:text-gray-100">{extra.title}</dt>
                                <dd className="mt-1 text-sm text-gray-600 dark:text-gray-400">{extra.body}</dd>
                            </div>
                        ))}
                    </dl>
                </section>

                <SectionCard title="How to join the beta">
                    <div className="grid gap-8 md:grid-cols-[1fr_auto] md:items-center">
                        <ol className="list-decimal space-y-3 pl-5 text-gray-700 dark:text-gray-300">
                            <li>
                                Install{' '}
                                <a
                                    tabIndex={0}
                                    href={TESTFLIGHT_APP_STORE_URL}
                                    className="text-primary underline"
                                    target="_blank"
                                    rel="noopener noreferrer"
                                >
                                    TestFlight
                                </a>{' '}
                                from the App Store on your iPhone or iPad.
                            </li>
                            <li>
                                Open the{' '}
                                <a
                                    tabIndex={0}
                                    href={TESTFLIGHT_JOIN_URL}
                                    className="text-primary underline"
                                    target="_blank"
                                    rel="noopener noreferrer"
                                >
                                    beta invite
                                </a>{' '}
                                on that device, then tap Accept and Install.
                            </li>
                            {accountsSignInEnabled() ? (
                                <>
                                    <li>Open Grid Squirrel and sign in with an email code or a passkey if available. If you already use the website, use the same email address.</li>
                                    <li>If you haven’t connected your Powerwall yet, sign in to Tesla when prompted to share your home’s energy data.</li>
                                </>
                            ) : (
                                <li>Open Grid Squirrel and tap Sign in with Tesla. Use the Tesla account that has access to your Powerwall.</li>
                            )}
                        </ol>
                        <div className="hidden flex-col items-center gap-2 md:flex">
                            <div
                                className="w-36 rounded-lg bg-white p-2 shadow-sm"
                                role="img"
                                aria-label="QR code for the Grid Squirrel TestFlight invite"
                                dangerouslySetInnerHTML={{ __html: qrSvg }}
                            />
                            <span className="text-xs text-gray-500 dark:text-gray-400">
                                On a computer? Scan with your iPhone camera.
                            </span>
                        </div>
                    </div>
                    <p className="mt-6 text-sm text-gray-600 dark:text-gray-400">
                        Want to try it first? Tap Try the demo on the sign-in screen to explore a sample home.
                    </p>
                </SectionCard>

                <SectionCard title="About the beta" bodyClassName="space-y-3 text-gray-700 dark:text-gray-300">
                    <p>
                        Grid Squirrel will stay free after the beta. We plan to keep it free for as long as we can
                        cover the server costs.
                    </p>
                    <p>
                        This is a test version, so expect rough edges. TestFlight lets you know when a new build is
                        ready.
                    </p>
                    <p>
                        Email feedback and support requests to{' '}
                        <a tabIndex={0} href={`mailto:${SUPPORT_EMAIL}`} className="text-primary underline">
                            {SUPPORT_EMAIL}
                        </a>
                        . The <Link tabIndex={0} href="/support" className="text-primary underline">support page</Link> lists what to
                        include in a report.
                    </p>
                </SectionCard>

                <div className="flex justify-center">
                    <JoinButton />
                </div>
            </div>
        </PageShell>
        </>
    );
}

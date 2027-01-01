import type { Metadata } from 'next';
import { observePage } from '@/lib/observability';
import { APP_TITLE, DEFAULT_DESCRIPTION, socialMetadata } from '@/lib/social-metadata';
import { WelcomeSignIn } from '@/components/auth/PasskeySignIn';
import { SignOutLanding } from '@/components/auth/SignOutLanding';
import { PASSKEY_KNOWN, prefersPasskey, SIGNED_OUT } from '@/lib/accounts/passkey-preference';
import { passkeysAvailableForHost } from '@/lib/accounts/webauthn-config';
import { cookies, headers } from 'next/headers';
import Image from 'next/image';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getAuthorizedSites } from '@/lib/auth-checks';
import { resolveReauthReason } from '@/lib/reauth';
import { SignInRequired } from '@/components/auth/SignInRequired';
import { AnnouncementRepo } from '@/features/announcements/server/announcement-repo';
import { LoginAnnouncement } from '@/features/announcements/components/LoginAnnouncement';
import { Button } from '@/components/ui/Button';
import { RedirectBanner } from '@/components/brand/RedirectBanner';
import solarHome from '@/assets/brand/solar-home.svg';
import { TeslaConsentNote } from '@/components/brand/TeslaConsentNote';
import { accountsSignInEnabled } from '@/lib/accounts/accounts-flag';

// Force dynamic rendering to always fetch fresh data
export const dynamic = 'force-dynamic';

export const metadata: Metadata = socialMetadata({
  title: APP_TITLE,
  description: DEFAULT_DESCRIPTION,
  hero: { url: '/og/home', alt: 'Grid Squirrel: see your home’s energy use and what it costs' },
});

export default observePage('/', async function Home() {
  const cookieStore = await cookies();
  const siteAuthToken = cookieStore.get('site_auth')?.value;

  const shouldPrompt = async () => prefersPasskey(cookieStore)
    && passkeysAvailableForHost((await headers()).get('host'));

  // If no token at all, show login screen
  if (!siteAuthToken) {
    if (await shouldPrompt()) redirect('/sign-in?callback=%2F');
    const offerEmail = accountsSignInEnabled();
    const offerPasskey = offerEmail && passkeysAvailableForHost((await headers()).get('host'));
    // Only the login screen shows the announcement.
    const latestAnnouncement = await new AnnouncementRepo().getLatest();
    return (
      <div data-sign-in className="flex min-h-[calc(100svh-4.5rem)] flex-col bg-linear-to-b from-[#e4f5ff] to-[#f5f2ff] dark:from-[#091433] dark:to-slate-950">
        {cookieStore.get(SIGNED_OUT)?.value === 'true' && <SignOutLanding />}
        <RedirectBanner />
        <div className="mx-auto my-auto flex w-full max-w-md flex-col items-center px-4 py-10">
          <section className="w-full overflow-hidden rounded-3xl bg-white text-center text-slate-950 shadow-sm ring-1 ring-black/5 dark:bg-slate-900 dark:text-white dark:ring-white/10">
            <Image unoptimized src={solarHome} alt="" width={480} height={176} preload fetchPriority="high" className="h-auto w-full" />
            <div className="px-6 py-6 sm:px-9">
              <h1 className="text-3xl font-semibold tracking-tight">Welcome</h1>
              <p className="mt-2 text-balance text-slate-700 dark:text-slate-300">
                Sign in to see your energy use and what it costs.
              </p>
              {/* With accounts on, Tesla is a connection made after sign-in, not a way to sign in. */}
              {offerPasskey ? (
                <WelcomeSignIn preferred={cookieStore.get(PASSKEY_KNOWN)?.value === 'true'} />
              ) : offerEmail ? (
                <a tabIndex={0} href="/sign-in" className="mt-6 block rounded-md">
                  <Button renderAs="span" size="lg" className="w-full dark:bg-cyan-200 dark:text-slate-950">
                    Sign in with email
                  </Button>
                </a>
              ) : (
                <>
                  <a tabIndex={0} href="/login" aria-describedby="tesla-consent-note" className="mt-6 block rounded-md">
                    <Button renderAs="span" size="lg" className="w-full dark:bg-cyan-200 dark:text-slate-950">
                      Sign in with Tesla
                    </Button>
                  </a>
                  <TeslaConsentNote id="tesla-consent-note" className="mt-3 text-balance" />
                </>
              )}
            </div>
          </section>
          <nav aria-label="Sign-in links" className="mt-4 flex flex-wrap justify-center gap-x-6 text-sm font-medium text-slate-700 dark:text-slate-300">
            <Link tabIndex={0} href="/privacy" className="py-3 hover:underline">Privacy</Link>
            <Link tabIndex={0} href="/ios" className="py-3 hover:underline">iPhone app</Link>
            <Link tabIndex={0} href="/support" className="py-3 hover:underline">Support</Link>
          </nav>
          <LoginAnnouncement announcement={latestAnnouncement} />
        </div>
      </div>
    );
  }

  // A current Home membership can satisfy the Tesla gate after session validation.
  const reason = await resolveReauthReason({ allowHomeRead: true });
  if (reason === 'session-expired' && await shouldPrompt()) redirect('/sign-in?callback=%2F');
  if (reason) return <SignInRequired reason={reason} callbackPath="/" />;

  // id + name is all the redirect needs; legacy tokens' stale IDs are dropped.
  // One site opens its dashboard; none (car-only) or several go to Products.
  const sites = await getAuthorizedSites('read');
  redirect(sites.length === 1 ? `/site/${sites[0].id}` : '/products');
});

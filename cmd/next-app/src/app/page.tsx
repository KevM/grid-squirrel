import type { Metadata } from 'next';
import { observePage } from '@/lib/observability';
import { APP_TITLE, DEFAULT_DESCRIPTION, socialMetadata } from '@/lib/social-metadata';
import { cookies } from 'next/headers';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getAuthorizedSites } from '@/lib/auth-checks';
import { resolveReauthReason } from '@/lib/reauth';
import { SignInRequired } from '@/components/auth/SignInRequired';
import { AnnouncementRepo } from '@/lib/announcement-repo';
import { LoginAnnouncement } from '@/components/LoginAnnouncement';
import { Button } from '@/components/ui/Button';
import { PageShell } from '@/components/ui/PageShell';
import { BatterySection } from '@/components/brand/battery-section';
import { RedirectBanner } from '@/components/brand/RedirectBanner';
import { TeslaConsentNote } from '@/components/brand/TeslaConsentNote';
import { BrandHero } from '@/components/brand/brand-hero';
import { SmartShiftSample } from '@/components/brand/smart-shift-sample';
import { BRAND_NAME } from '@/lib/brand';

// Force dynamic rendering to always fetch fresh data
export const dynamic = 'force-dynamic';

export const metadata: Metadata = socialMetadata({
  title: APP_TITLE,
  description: DEFAULT_DESCRIPTION,
  hero: { url: '/og/home', alt: 'Monitor usage, track costs, maximize savings' },
});

export default observePage('/', async function Home() {
  const cookieStore = await cookies();
  const siteAuthToken = cookieStore.get('site_auth')?.value;

  // If no token at all, show login screen
  if (!siteAuthToken) {
    // Only the login screen shows the announcement.
    const latestAnnouncement = await new AnnouncementRepo().getLatest();
    return (
      <div className="bg-bg-muted/30">
        <RedirectBanner />
        <PageShell
          maxWidth="4xl"
          padding="relaxed"
          className="flex items-center justify-center"
        >
          <div className="w-full space-y-6">
            <BrandHero subline="Time your heavy energy use for when grid power is cheapest, and save your battery for when rates spike.">
              <a tabIndex={0} href="/login" aria-describedby="tesla-consent-note">
                <Button renderAs="span" size="lg">
                  Login with Tesla
                </Button>
              </a>
              <Link tabIndex={0} href="/about">
                <Button renderAs="span" size="lg" variant="outline">
                  Learn More
                </Button>
              </Link>
              <TeslaConsentNote id="tesla-consent-note" className="w-full" />
            </BrandHero>

            <div className="flex justify-center">
              <Link tabIndex={0} href="/ios" className="text-sm font-medium text-primary underline-offset-4 hover:underline">
                New: the {BRAND_NAME} iPhone app is in beta. Join on TestFlight →
              </Link>
            </div>

            <SmartShiftSample />

            <BatterySection />

            <div className="flex justify-center">
              <LoginAnnouncement announcement={latestAnnouncement} />
            </div>
          </div>
        </PageShell>
      </div>
    );
  }

  // DB-backed: a revoked or Tesla-disconnected session shows the sign-in
  // screen; site membership comes from the DB, not the JWT claims.
  const reason = await resolveReauthReason();
  if (reason) return <SignInRequired reason={reason} callbackPath="/" />;

  // id + name is all the redirect needs; legacy tokens' stale IDs are dropped.
  // One site opens its dashboard; none (car-only) or several go to Products.
  const sites = await getAuthorizedSites();
  redirect(sites.length === 1 ? `/site/${sites[0].id}` : '/products');
});

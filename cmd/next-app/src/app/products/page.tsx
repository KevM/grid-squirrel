import type { Metadata } from 'next';
import { observePage, logSessionRejection } from '@/lib/observability';
import { resolveReauthReason } from '@/lib/reauth';
import { callbackPathWithQuery } from '@/lib/callback-path';
import { SignInRequired } from '@/components/auth/SignInRequired';
import { loadProducts } from '@/features/products/server/load-products';
import { ProductCards } from '@/features/products/components/ProductCards';
import Link from 'next/link';
import { NoSupportedProducts } from '@/features/products/components/NoSupportedProducts';
import { NoPowerwallYet } from '@/features/products/components/no-powerwall-yet';
import { PageHeader } from '@/components/ui/PageHeader';
import { PageShell } from '@/components/ui/PageShell';
import { BRAND_NAME } from '@/lib/brand';

export const metadata: Metadata = { title: `Tesla Products | ${BRAND_NAME}` };

export const dynamic = 'force-dynamic';

type ProductsSearchParams = Promise<{ debugNoEnergy?: string | string[] }>;

export default observePage('/products', async function ProductsPage({ searchParams }: { searchParams: ProductsSearchParams }) {
    const query = await searchParams;
    const debugNoEnergyRaw = query.debugNoEnergy;
    const debugNoEnergy = Array.isArray(debugNoEnergyRaw) ? debugNoEnergyRaw.includes('1') : debugNoEnergyRaw === '1';
    const shouldHideEnergyForDebug = process.env.NODE_ENV !== 'production' && debugNoEnergy;

    // DB-backed: a session revoked by sign-out-everywhere must not reach the
    // user's Tesla account even though its JWT signature is still valid.
    const reason = await resolveReauthReason({ allowHomeRead: true });
    if (reason) {
        if (reason === 'signed-out') logSessionRejection('missing-cookie');
        return <SignInRequired reason={reason} callbackPath={callbackPathWithQuery('/products', query)} />;
    }

    const { products, hasEnergyProducts } = await loadProducts(shouldHideEnergyForDebug);

    return (
        <PageShell maxWidth="6xl" className="mt-8">
            <div className="space-y-6">
                <PageHeader title="Tesla Products" density="compact" />
                {!hasEnergyProducts && (
                    <NoPowerwallYet />
                )}
                {products.length > 0 ? (
                    <ProductCards products={products} />
                ) : (
                    <NoSupportedProducts />
                )}
                {!hasEnergyProducts && (
                    <p className="text-sm text-muted-foreground">
                        Not planning to use Grid Squirrel? <Link tabIndex={0} href="/account-delete" prefetch={false} className="text-primary underline">Delete your account</Link>.
                    </p>
                )}
            </div>
        </PageShell>
    );
});

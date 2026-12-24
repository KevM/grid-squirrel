import type { Metadata } from 'next';

import { redirect } from 'next/navigation';
import { isUserAdmin } from '@/lib/auth-checks';
import { resolveReauthReason } from '@/lib/reauth';
import { SignInRequired } from '@/components/auth/SignInRequired';
import { AdminDashboard } from './AdminDashboard';
import { BRAND_NAME } from '@/lib/brand';

export const metadata: Metadata = { title: `Admin Dashboard | ${BRAND_NAME}` };

export const dynamic = 'force-dynamic';

export default async function AdminPage() {
    const reason = await resolveReauthReason();
    if (reason) return <SignInRequired reason={reason} callbackPath="/admin" />;

    const isAdmin = await isUserAdmin();
    if (!isAdmin) {
        redirect('/'); // Or show unauthorized message
    }

    return <AdminDashboard />;
}

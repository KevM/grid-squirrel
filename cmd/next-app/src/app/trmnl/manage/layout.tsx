import type { Metadata } from 'next';
import { BRAND_NAME } from '@/lib/brand';

export const metadata: Metadata = { title: `Manage Trmnl Connection | ${BRAND_NAME}` };

export default function Layout({ children }: Readonly<{ children: React.ReactNode }>) {
    return children;
}

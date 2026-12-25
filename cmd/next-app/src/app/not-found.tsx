import Link from 'next/link';
import { Button } from '@/components/ui/Button';
import { BRAND_NAME } from '@/lib/brand';
import styles from './not-found.module.css';

export const metadata = { title: `Page not found | ${BRAND_NAME}` };

export default function NotFound() {
    return (
        <div data-not-found className={styles.page}>
            <div className={styles.sky} />
            <div className={styles.message}>
                <h1 className="font-extrabold uppercase tracking-[0.2em] text-[#89faff]">
                    <span className="sr-only">404 · </span>Page not found
                </h1>
                <p className="mt-3 text-balance font-extrabold tracking-tight">We couldn’t find that page.</p>
                <Link href="/" tabIndex={0} className="mt-8 inline-block">
                    <Button renderAs="span" size="lg" className={styles.home}>
                        Back to {BRAND_NAME}
                    </Button>
                </Link>
            </div>
        </div>
    );
}

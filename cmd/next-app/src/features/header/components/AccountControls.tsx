import Link from 'next/link';
import { Button } from '@/components/ui/Button';
import { NewsNotificationIcon } from './NewsNotificationIcon';
import type { useHeaderNews } from '../use-header-news';

export function AccountControls({ showStyleGuide, news, closeMenu }: {
    showStyleGuide: boolean;
    news: ReturnType<typeof useHeaderNews>;
    closeMenu?: () => void;
}) {
    return (
        <>
            {showStyleGuide && (
                <Link
                    tabIndex={0}
                    href="/styleguide"
                    title="Style Guide" aria-label="Style Guide"
                    onClick={closeMenu}
                >
                    <Button appearance="glyph" renderAs="span" className="hover:text-indigo-600 dark:hover:text-indigo-400">
                        <svg aria-hidden="true" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className="w-6 h-6">
                            <path strokeLinecap="round" strokeLinejoin="round" d="M11.25 4.5l7.5 7.5-7.5 7.5m-6-15l7.5 7.5-7.5 7.5" />
                        </svg>
                    </Button>
                </Link>
            )}

            <Link
                tabIndex={0}
                href="/account"
                title="Account" aria-label="Account"
                onClick={closeMenu}
            >
                <Button appearance="glyph" renderAs="span" className="hover:text-blue-600 dark:hover:text-blue-400">
                    <svg aria-hidden="true" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className="w-6 h-6">
                        <path strokeLinecap="round" strokeLinejoin="round" d="M15.75 6a3.75 3.75 0 11-7.5 0 3.75 3.75 0 017.5 0zM4.501 20.118a7.5 7.5 0 0114.998 0A17.933 17.933 0 0112 21.75c-2.676 0-5.216-.584-7.499-1.632z" />
                    </svg>
                </Button>
            </Link>

            <NewsNotificationIcon {...news} onClick={closeMenu} />

            <form action="/logout" method="POST" onSubmit={closeMenu}>
                <Button
                    type="submit"
                    appearance="glyph"
                    className="hover:text-red-600 dark:hover:text-red-400"
                    title="Logout"
                    aria-label="Logout"
                >
                    <svg aria-hidden="true" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className="w-6 h-6">
                        <path strokeLinecap="round" strokeLinejoin="round" d="M15.75 9V5.25A2.25 2.25 0 0013.5 3h-6a2.25 2.25 0 00-2.25 2.25v13.5A2.25 2.25 0 007.5 21h6a2.25 2.25 0 002.25-2.25V15M12 9l-3 3m0 0l3 3m-3-3h12.75" />
                    </svg>
                </Button>
            </form>
        </>
    );
}

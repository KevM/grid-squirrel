'use client';

import { useLayoutEffect, useEffect, useSyncExternalStore, type JSX, type ReactNode } from 'react';
import { usePathname } from 'next/navigation';
import { getAuthRequiredSnapshot, installAuthFetchInterceptor, subscribeAuthRequired } from '@/lib/auth-required-client';
import { SignInRequired } from './SignInRequired';

interface AuthRequiredProviderProps {
    children: ReactNode;
    /** Read on the server: client code cannot see the ACCOUNTS_SIGN_IN env var. */
    accountsOn?: boolean;
}

const subscribe = (listener: () => void) => subscribeAuthRequired(listener);
const getSnapshot = () => getAuthRequiredSnapshot();

export function AuthRequiredProvider({ children, accountsOn }: AuthRequiredProviderProps): JSX.Element {
    const pathname = usePathname() ?? '/';
    useLayoutEffect(() => {
        if (typeof window === 'undefined') return;
        return installAuthFetchInterceptor(window);
    }, [pathname]);

    const snapshot = useSyncExternalStore(subscribe, getSnapshot, () => null);
    const reason = snapshot?.reason ?? null;
    const isCurrentRoute = snapshot !== null && snapshot.path === pathname;

    useEffect(() => {
        if (isCurrentRoute) document.getElementById('main-content')?.focus();
    }, [isCurrentRoute]);

    if (isCurrentRoute && reason) {
        const callbackPath = typeof window === 'undefined' ? pathname : `${pathname}${window.location.search}`;
        return <SignInRequired reason={reason} callbackPath={callbackPath} accountsOn={accountsOn} />;
    }
    return <>{children}</>;
}

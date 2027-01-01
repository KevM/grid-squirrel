'use client';

import { useState, useRef, useEffect } from 'react';
import Link from 'next/link';
import { isValidSiteId } from '@/features/site-state/site-live-data-client';
import { Spinner } from '@/components/ui/Spinner';
import { useSiteLiveView } from '@/features/site-state/components/use-site-store';
import { useEscapeKey } from '@/lib/use-escape-key';
import { buildHeaderMetricsModel } from '../presentation/header-metrics';
import { HeaderMetricsStrip, LiveStateIndicator } from './HeaderMetricsStrip';

export function LiveStatsShell({
    children,
    href,
    isExpanded,
    setIsExpanded,
    shellRef
}: {
    children: React.ReactNode;
    href?: string;
    isExpanded: boolean;
    setIsExpanded: (v: boolean) => void;
    shellRef: React.RefObject<HTMLElement | null>;
}) {

    const handleClick = (e: React.MouseEvent) => {
        // On a phone the first activation expands the metrics; the next one follows the link.
        if (href && !isExpanded && window.innerWidth < 768) {
            e.preventDefault();
            e.stopPropagation();
            setIsExpanded(true);
        }
    };

    const shellClass = isExpanded
        ? "absolute md:relative top-2 md:top-auto left-[48px] right-0 md:left-auto md:right-auto w-auto h-auto min-h-[40px] md:h-auto z-50 md:z-0 flex items-center justify-center gap-2 md:gap-3 rounded-lg border border-gray-200 bg-white dark:border-slate-800 dark:bg-slate-900 px-3 py-2 md:py-1.5 shadow-md md:shadow-sm md:border-gray-200 md:bg-bg-muted/60 dark:md:bg-slate-900/70 md:px-2.5 md:py-1.5 md:justify-start overflow-hidden transition-all duration-300 ease-in-out cursor-pointer group"
        : "relative md:relative min-h-[34px] flex items-center justify-center gap-2 md:gap-3 rounded-lg border border-transparent bg-gray-100/50 dark:bg-slate-800/40 px-1 @min-[15rem]/live:px-2 py-1 shadow-sm md:border-gray-200 md:bg-bg-muted/60 dark:md:bg-slate-900/70 md:px-2.5 md:py-1.5 md:justify-start overflow-hidden transition-all duration-300 ease-in-out cursor-pointer hover:shadow-md group";

    const titleText = isExpanded
        ? "Click to view live detail page"
        : "Click to expand live metrics";

    if (!href) {
        return <div className={shellClass}>{children}</div>;
    }

    return (
        <Link
            tabIndex={0}
            ref={shellRef as React.RefObject<HTMLAnchorElement>}
            href={href}
            // The live page refreshes from Tesla when rendered; do not prefetch it.
            prefetch={false}
            onClick={handleClick}
            className={shellClass}
            title={titleText}
        >
            {children}
        </Link>
    );
}

export function HeaderLiveStats({ siteId }: { siteId: string }) {
    // Shared SiteStore: power every minute while visible, today's record kept
    // current; sparklines and headroom are derived locally.
    const view = useSiteLiveView(siteId, { poll: true });
    const [isExpanded, setIsExpanded] = useState(false);
    const shellRef = useRef<HTMLElement | null>(null);

    useEscapeKey(isExpanded, () => setIsExpanded(false));

    // Document click listener to collapse on click outside
    useEffect(() => {
        if (!isExpanded) return;

        const dismissOutside = (event: MouseEvent | TouchEvent) => {
            if (shellRef.current && event.target instanceof Node && !shellRef.current.contains(event.target)) {
                setIsExpanded(false);
            }
        };

        document.addEventListener('mousedown', dismissOutside);
        document.addEventListener('touchstart', dismissOutside);

        return () => {
            document.removeEventListener('mousedown', dismissOutside);
            document.removeEventListener('touchstart', dismissOutside);
        };
    }, [isExpanded]);

    const detailHref = isValidSiteId(siteId) ? `/site/${siteId}/live` : undefined;

    return (
        <LiveStatsShell href={detailHref} isExpanded={isExpanded} setIsExpanded={setIsExpanded} shellRef={shellRef}>
            {view.status === 'loading' && detailHref ? (
                <>
                    <LiveStateIndicator tone="loading" label="Live" isExpanded={isExpanded} />
                    <div className="inline-flex items-center gap-1 text-xs text-gray-600 dark:text-gray-300 shrink-0">
                        <Spinner size="sm" className="text-blue-500 dark:text-blue-400" />
                        <span className="hidden sm:inline font-medium">Syncing…</span>
                    </div>
                </>
            ) : view.power ? (
                <HeaderMetricsStrip
                    model={buildHeaderMetricsModel({ ...view.power.live, stateOfCharge: view.power.stateOfCharge })}
                    sparklines={view.sparklines}
                    sparklineScales={view.sparklineScales}
                    loadHeadroom={view.loadHeadroom}
                    isExpanded={isExpanded}
                />
            ) : (
                <>
                    <LiveStateIndicator tone="error" label="Live" isExpanded={isExpanded} />
                    <span className="text-xs sm:text-sm font-medium text-red-700 dark:text-red-300 shrink-0">
                        <span className="hidden sm:inline">Status </span>unavailable
                    </span>
                </>
            )}
        </LiveStatsShell>
    );
}

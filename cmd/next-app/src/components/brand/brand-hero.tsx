import type { ReactNode } from 'react';

import { BRAND_NAME, BRAND_TAGLINE } from '@/lib/brand';

interface BrandHeroProps {
    /** The line under the headline. */
    subline: ReactNode;
    /** Optional actions under the sub-line. */
    children?: ReactNode;
}

/**
 * The Grid Squirrel hero: wordmark, headline and sub-line over the town artwork. Horizon (day)
 * shows in light mode and Voltage (night) in dark mode, switched by `prefers-color-scheme` like
 * the rest of the app. Wide layouts set the text over the open sky; narrow ones stack it below.
 */
export function BrandHero({ subline, children }: BrandHeroProps) {
    return (
        <section
            aria-label={BRAND_NAME}
            className="@container relative overflow-hidden rounded-xl bg-linear-to-b from-[#92d9ff] to-[#e7d8ff] text-[#10193b] dark:bg-none dark:bg-[#091433] dark:text-white"
        >
            <picture className="block">
                <source media="(prefers-color-scheme: dark)" srcSet="/brand/voltage-skyline.svg" />
                <img
                    src="/brand/horizon-artwork.svg"
                    alt=""
                    width={1440}
                    height={756}
                    loading="eager"
                    fetchPriority="high"
                    className="block aspect-[3/2] w-full object-cover object-right dark:[mask-image:linear-gradient(transparent,#000_17%)] @3xl:aspect-auto @3xl:dark:[mask-image:none]"
                />
            </picture>
            <div className="relative px-6 pt-4 pb-6 text-left @3xl:absolute @3xl:top-[9%] @3xl:left-[5.5%] @3xl:w-1/2 @3xl:p-0">
                <p className="flex items-center gap-2 text-2xl font-semibold tracking-tight whitespace-nowrap @3xl:text-[clamp(22px,3.3cqw,34px)]">
                    <picture className="shrink-0">
                        <source media="(prefers-color-scheme: dark)" srcSet="/brand/voltage-mark.svg" />
                        <img src="/brand/horizon-mark.svg" alt="" width={45} height={43} className="h-[1.3em] w-auto" />
                    </picture>
                    {BRAND_NAME}
                </p>
                <h1 className="mt-3 text-4xl leading-[1.05] font-bold tracking-tight text-balance @3xl:text-[5.4cqw]">
                    {BRAND_TAGLINE}
                </h1>
                <p className="mt-3 max-w-[34ch] text-base font-medium @3xl:text-[clamp(15px,1.9cqw,20px)]">{subline}</p>
                {children ? <div className="mt-5 flex flex-wrap gap-3">{children}</div> : null}
            </div>
        </section>
    );
}

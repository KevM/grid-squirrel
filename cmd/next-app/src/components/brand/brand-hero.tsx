import { getImageProps } from 'next/image';
import horizonArtwork from '@/assets/brand/horizon-artwork.svg';
import voltageSkyline from '@/assets/brand/voltage-skyline.svg';
import { BRAND_NAME, BRAND_TAGLINE } from '@/lib/brand';

// Imported, so served from content-hashed /_next/static/media URLs (immutable, no proxy hop).
// SVGs are not run through the optimizer.
const ART = { alt: '', width: 1440, height: 756, unoptimized: true } as const;
const nightSrc = getImageProps({ ...ART, src: voltageSkyline }).props.src;
const daySrc = getImageProps({ ...ART, src: horizonArtwork }).props.src;

interface BrandHeroProps {
    /** The line under the headline. */
    subline: string;
}

/**
 * The Grid Squirrel hero: headline and sub-line over the town artwork. Horizon (day)
 * shows in light mode and Voltage (night) in dark mode, switched by `prefers-color-scheme` like
 * the rest of the app. Wide layouts set the text over the open sky; narrow ones stack it below.
 */
export function BrandHero({ subline }: BrandHeroProps) {
    return (
        <section
            aria-label={BRAND_NAME}
            className="@container relative overflow-hidden rounded-xl bg-linear-to-b from-[#92d9ff] to-[#e7d8ff] text-[#10193b] dark:bg-none dark:bg-[#091433] dark:text-white"
        >
            <picture className="block">
                <source media="(prefers-color-scheme: dark)" srcSet={nightSrc} />
                <img
                    src={daySrc}
                    alt=""
                    width={1440}
                    height={756}
                    loading="eager"
                    fetchPriority="high"
                    className="block aspect-[3/2] w-full object-cover object-right dark:[mask-image:linear-gradient(transparent,#000_17%)] @3xl:aspect-auto @3xl:dark:[mask-image:none]"
                />
            </picture>
            <div className="relative px-6 pt-4 pb-6 text-left @3xl:absolute @3xl:top-[9%] @3xl:left-[5.5%] @3xl:w-1/2 @3xl:p-0">
                <h1 className="text-4xl leading-[1.05] font-bold tracking-tight text-balance @3xl:text-[5.4cqw]">
                    {BRAND_TAGLINE}
                </h1>
                <p className="mt-3 max-w-[34ch] text-base font-medium @3xl:text-[clamp(15px,1.9cqw,20px)]">{subline}</p>
            </div>
        </section>
    );
}

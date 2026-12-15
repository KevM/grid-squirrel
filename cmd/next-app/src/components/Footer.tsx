import Image from 'next/image';
import Link from 'next/link';
import { BRAND_NAME, TRANSITION_COPY } from '@/lib/brand';

const linkStyle = 'w-fit py-1.5 hover:text-white hover:underline underline-offset-4 focus-visible:outline-offset-4';

export function Footer() {
    return (
        <footer data-site-chrome className="mt-auto bg-[#101938] text-slate-200">
            <div className="mx-auto max-w-6xl px-5 sm:px-8">
                <div className="flex flex-col gap-8 py-10 lg:flex-row lg:items-center lg:justify-between">
                    <div className="flex flex-col items-center gap-4 text-center sm:flex-row sm:gap-6 sm:text-left">
                        <Image
                            src="/brand/night-watch.svg"
                            alt=""
                            width={160}
                            height={144}
                            className="w-36 shrink-0 rounded-t-full sm:w-40"
                        />
                        <div className="max-w-sm">
                            <h2 className="text-2xl font-bold tracking-tight text-white">{BRAND_NAME}</h2>
                            <p className="mt-2 text-sm leading-relaxed">
                                Run the dishwasher when rates are low. Tuck away a little sunshine
                                in your battery for the evening rush.
                            </p>
                        </div>
                    </div>
                    <nav aria-label="Footer" className="grid grid-cols-2 gap-x-6 text-sm sm:gap-x-12">
                        <div className="flex flex-col">
                            <Link tabIndex={0} href="/about" className={linkStyle}>About</Link>
                            <Link tabIndex={0} href="/ios" className={linkStyle}>iPhone App (Beta)</Link>
                            <Link tabIndex={0} href="/mcp" className={linkStyle}>Use with AI assistants</Link>
                        </div>
                        <div className="flex flex-col">
                            <Link tabIndex={0} href="/support" className={linkStyle}>Support</Link>
                            <a tabIndex={0} href="https://discord.gg/KCweVtVNAB" target="_blank" rel="noopener noreferrer" className={linkStyle}>
                                Discord
                            </a>
                            <Link tabIndex={0} href="/privacy" className={linkStyle}>Privacy Policy</Link>
                        </div>
                    </nav>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/15 py-6 text-sm">
                    <p>{TRANSITION_COPY.footer}</p>
                    <p>
                        &copy; {new Date().getFullYear()} {BRAND_NAME}. All rights reserved.
                        {process.env.VERCEL_GIT_COMMIT_SHA && (
                            <span className="ml-4 font-mono text-xs">
                                v:{process.env.VERCEL_GIT_COMMIT_SHA.substring(0, 7)}
                            </span>
                        )}
                    </p>
                </div>
            </div>
        </footer>
    );
}

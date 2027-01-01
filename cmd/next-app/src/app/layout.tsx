import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import "./globals.css";

import { GlobalHeader } from "@/features/header/components/GlobalHeader";
import { Footer } from "@/components/Footer";
import { getAppBaseUrl } from "@/lib/url-utils";
import { APP_TITLE, DEFAULT_DESCRIPTION, socialMetadata } from "@/lib/social-metadata";
import { APP_ICONS } from "@/lib/app-icons";
import { ToastProvider } from "@/components/ui/Toast";
import { accountsSignInEnabled } from "@/lib/accounts/accounts-flag";
import { AuthRequiredProvider } from "@/components/auth/AuthRequiredProvider";


const geistSans = localFont({
  src: "./fonts/geist-latin.woff2",
  variable: "--font-geist-sans",
  weight: "100 900",
});

const geistMono = localFont({
  src: "./fonts/geist-mono-latin.woff2",
  variable: "--font-geist-mono",
  weight: "100 900",
});

export const viewport: Viewport = {
  colorScheme: 'light dark',
};

export const metadata: Metadata = {
  title: APP_TITLE,
  description: DEFAULT_DESCRIPTION,
  metadataBase: new URL(getAppBaseUrl()),
  ...socialMetadata({ title: APP_TITLE, description: DEFAULT_DESCRIPTION }),
  icons: APP_ICONS,
  alternates: {
    types: {
      'application/rss+xml': '/feed.xml',
    },
  },
};

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body
        suppressHydrationWarning
        className={`${geistSans.variable} ${geistMono.variable} antialiased flex flex-col min-h-screen`}
      >
        <ToastProvider>
          <GlobalHeader />
          <main id="main-content" tabIndex={-1} className="flex-grow min-h-screen has-[>[data-sign-in]]:min-h-0 focus:outline-none">
            <AuthRequiredProvider accountsOn={accountsSignInEnabled()}>
              {children}
            </AuthRequiredProvider>
          </main>
          <Footer />
        </ToastProvider>
      </body>
    </html>
  );
}

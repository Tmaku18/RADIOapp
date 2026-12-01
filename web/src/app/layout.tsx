import type { Metadata, Viewport } from 'next';
import { Inter, Space_Grotesk, Geist_Mono, Lora, Caveat, Unbounded, Outfit, JetBrains_Mono } from 'next/font/google';
import { ThemeProvider } from 'next-themes';
import { SpeedInsights } from "@vercel/speed-insights/next";
import './globals.css';
import { AuthProvider } from '@/contexts/AuthContext';
import { Toaster } from '@/components/ui/sonner';
import { KeyboardDismiss } from '@/components/keyboard-dismiss';
import { PlaybackLayout } from '@/components/playback';
import { getSiteUrl } from '@/lib/site-url';
import { NETWORX_APP_ICON, NETWORX_OG_IMAGE } from '@/lib/brand-assets';
import { SHARE_BRIEF } from '@/lib/share-brief';

const APP_NAME = 'NETWORX Radio';
const APP_DESCRIPTION = SHARE_BRIEF;
const SITE_URL = getSiteUrl();

const inter = Inter({
  variable: '--font-inter',
  subsets: ['latin'],
});

const spaceGrotesk = Space_Grotesk({
  variable: '--font-space-grotesk',
  subsets: ['latin'],
});

const lora = Lora({
  variable: '--font-lora',
  subsets: ['latin'],
  weight: ['400', '500', '600', '700'],
});

const geistMono = Geist_Mono({
  variable: '--font-geist-mono',
  subsets: ['latin'],
});

// Story / “4 AM” moments: human, imperfect, handwritten authenticity.
const story = Caveat({
  variable: '--font-story',
  subsets: ['latin'],
  weight: ['400', '500', '600', '700'],
});

const unbounded = Unbounded({
  variable: '--font-unbounded',
  subsets: ['latin'],
  weight: ['400', '700', '800', '900'],
});

const outfit = Outfit({
  variable: '--font-outfit',
  subsets: ['latin'],
  weight: ['300', '400', '500', '600', '700'],
});

const jetbrainsMono = JetBrains_Mono({
  variable: '--font-jetbrains-mono',
  subsets: ['latin'],
  weight: ['400', '500', '700'],
});

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  applicationName: APP_NAME,
  title: 'NETWORX Radio — The Butterfly Effect',
  description: APP_DESCRIPTION,
  keywords: ['radio', 'music', 'underground', 'artists', 'streaming', 'promotion', 'networx'],
  manifest: '/manifest.json',
  icons: {
    icon: NETWORX_APP_ICON,
    apple: NETWORX_APP_ICON,
  },
  alternates: {
    canonical: '/',
  },
  appleWebApp: {
    capable: true,
    statusBarStyle: 'black-translucent',
    title: APP_NAME,
  },
  openGraph: {
    title: 'NETWORX Radio — The Butterfly Effect',
    description: APP_DESCRIPTION,
    type: 'website',
    url: SITE_URL,
    siteName: APP_NAME,
    images: [
      {
        url: NETWORX_OG_IMAGE,
        width: 1200,
        height: 1200,
        type: 'image/jpeg',
        alt: 'NETWORX RADIO — The Butterfly Effect',
      },
    ],
  },
  twitter: {
    card: 'summary_large_image',
    title: 'NETWORX Radio — The Butterfly Effect',
    description: APP_DESCRIPTION,
    images: [
      {
        url: NETWORX_OG_IMAGE,
        width: 1200,
        height: 1200,
        alt: 'NETWORX RADIO — The Butterfly Effect',
      },
    ],
  },
};

export const viewport: Viewport = {
  themeColor: '#00f5ff',
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body
        className={`${inter.variable} ${spaceGrotesk.variable} ${lora.variable} ${geistMono.variable} ${story.variable} ${unbounded.variable} ${outfit.variable} ${jetbrainsMono.variable} antialiased font-sans`}
        suppressHydrationWarning
      >
        <ThemeProvider attribute="class" defaultTheme="dark" enableSystem storageKey="networx-theme" disableTransitionOnChange>
          <AuthProvider>
            <PlaybackLayout>{children}</PlaybackLayout>
          </AuthProvider>
          <KeyboardDismiss />
          <Toaster />
          <SpeedInsights />
        </ThemeProvider>
      </body>
    </html>
  );
}

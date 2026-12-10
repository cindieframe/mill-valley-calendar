import type { Metadata } from "next";
import { serif, sans } from "./lib/fonts";
import { bulletin, siteCssVars } from "./lib/tokens";
import "./globals.css";
import Analytics from "./components/Analytics";

// Pages set their own title; "%s | Townstir" adds the site name.
export const metadata: Metadata = {
  title: {
    default: "Townstir — things to do in Mill Valley and Marin",
    template: "%s | Townstir",
  },
  description: "Concerts, talks, classes, kids' activities and more in Mill Valley and around Marin County, gathered from local organizations' own calendars.",
  verification: {
    google: "uf1jmebJXluc-pzzJqJq5Cz5atYEV2jY06YcJGGwgF4",
  },
  openGraph: {
    title: "Townstir — things to do in Mill Valley and Marin",
    description: "Concerts, talks, classes, kids' activities and more, gathered from local organizations' own calendars.",
    url: "https://www.townstir.com",
    siteName: "Townstir",
    type: "website",
  },
  twitter: {
    card: "summary",
    title: "Townstir — things to do in Mill Valley and Marin",
    description: "Concerts, talks, classes, kids' activities and more, gathered from local organizations' own calendars.",
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    // Fonts and design colors are set here once, for every page (see app/globals.css).
    <html lang="en" className={`${serif.variable} ${sans.variable}`}>
      <head>
        <style dangerouslySetInnerHTML={{ __html: siteCssVars() }} />
        <link rel="manifest" href="/manifest.json" />
        <meta name="theme-color" content={bulletin.paper} />
        <meta name="apple-mobile-web-app-capable" content="yes" />
        <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />
        <meta name="apple-mobile-web-app-title" content="Townstir" />
        <link rel="apple-touch-icon" href="/apple-touch-icon.png" />
      </head>
      <body>
        <script dangerouslySetInnerHTML={{ __html: `
          if ('serviceWorker' in navigator) {
            window.addEventListener('load', function() {
              navigator.serviceWorker.register('/sw.js');
            });
          }
        `}} />
        <Analytics />
        {children}
      </body>
    </html>
  );
}
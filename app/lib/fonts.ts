// app/lib/fonts.ts
// The site's fonts, loaded by next/font (no layout shift). app/layout.tsx puts
// both .variable classes on <html>, so every page can use var(--font-serif) /
// var(--font-sans) in CSS, or fonts.serif / fonts.sans (app/lib/tokens.ts) inline.
// To change a font for the whole site, change it here.
//
// The font files live in app/fonts/ (Latin, variable, from Fontsource; SIL Open
// Font License — see the LICENSE files there) instead of being downloaded from
// Google Fonts on every build. Since Dec 2026 Google's font URLs broke
// next/font/google's build (Turbopack: "next/font/google queries have exactly
// one entry"), and keeping the files here means Google can't break a deploy.

import localFont from 'next/font/local'

export const serif = localFont({
  // Variable font with weight 200–900 and the optical-size axis (opsz 8–60):
  // big headings get the finer "display" shapes instead of chunky text shapes.
  src: [
    { path: '../fonts/SourceSerif4-latin-variable.woff2', weight: '200 900', style: 'normal' },
    { path: '../fonts/SourceSerif4-latin-variable-italic.woff2', weight: '200 900', style: 'italic' },
  ],
  variable: '--font-serif',
  display: 'swap',
  fallback: ['Georgia', 'serif'],
  adjustFontFallback: 'Times New Roman',
})

export const sans = localFont({
  src: [{ path: '../fonts/PublicSans-latin-variable.woff2', weight: '100 900', style: 'normal' }],
  variable: '--font-sans',
  display: 'swap',
  fallback: ['system-ui', 'sans-serif'],
})

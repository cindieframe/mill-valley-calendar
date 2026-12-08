// app/lib/fonts.ts
// Fonts for the "town bulletin" design. Loaded by next/font (self-hosted,
// no layout shift). Use the .variable classes on a wrapper, then
// var(--font-serif) / var(--font-sans) in CSS.

import { Public_Sans, Source_Serif_4 } from 'next/font/google'

export const serif = Source_Serif_4({
  subsets: ['latin'],
  // Load the variable font (no fixed weights) so the optical-size axis is kept:
  // big headings use the finer "display" shapes instead of chunky text shapes.
  style: ['normal', 'italic'],
  axes: ['opsz'],
  variable: '--font-serif',
  display: 'swap',
})

export const sans = Public_Sans({
  subsets: ['latin'],
  weight: ['400', '500', '600', '700'],
  variable: '--font-sans',
  display: 'swap',
})

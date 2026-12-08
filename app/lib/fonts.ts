// app/lib/fonts.ts
// Fonts for the "town bulletin" design. Loaded by next/font (self-hosted,
// no layout shift). Use the .variable classes on a wrapper, then
// var(--font-serif) / var(--font-sans) in CSS.

import { Public_Sans, Source_Serif_4 } from 'next/font/google'

export const serif = Source_Serif_4({
  subsets: ['latin'],
  weight: ['600', '700'],
  style: ['normal', 'italic'],
  variable: '--font-serif',
  display: 'swap',
})

export const sans = Public_Sans({
  subsets: ['latin'],
  weight: ['400', '500', '600', '700'],
  variable: '--font-sans',
  display: 'swap',
})

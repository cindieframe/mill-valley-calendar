// A small line drawing above the town name — Townstir's personality without
// depending on event photos. One drawing per town; towns without one show nothing.
// The SVG is wide (1100 × 64) and is cropped from the center on narrow screens
// (preserveAspectRatio "xMidYMax slice"), so key shapes sit in the middle.
//
// Mill Valley: first sketch (Mt. Tamalpais ridge and redwoods).
// Replace with an illustrator's drawing when one exists — same size and colors.

import s from './calendar.module.css'

const GREEN = '#2E6B47'

function MillValley() {
  return (
    <>
      <circle cx="770" cy="47" r="8" fill="#F3D79A" />
      {/* Drawn on a 0–100 grid, squeezed into the shallow band (y 38–100). */}
      <g transform="translate(0 38) scale(1 0.765) translate(0 -19)">
      {/* Mt. Tam — long ridge rising to its double summit */}
      <path d="M0 84 C150 80 300 72 400 58 C450 51 480 38 510 28 C522 23 532 24 540 30 C548 36 556 35 566 29 C578 22 590 24 604 33 C650 54 760 66 900 74 C980 78 1050 80 1100 81 L1100 100 L0 100 Z" fill="#DCEAE0" />
      <path d="M0 84 C150 80 300 72 400 58 C450 51 480 38 510 28 C522 23 532 24 540 30 C548 36 556 35 566 29 C578 22 590 24 604 33 C650 54 760 66 900 74 C980 78 1050 80 1100 81" fill="none" stroke="#8DB39A" strokeWidth="1.5" />
      {/* nearer hills */}
      <path d="M0 93 C200 86 400 88 560 92 C720 96 900 86 1100 92 L1100 100 L0 100 Z" fill="#BFD7C6" />
      {/* redwoods */}
      <g fill={GREEN}>
        <path d="M70 100 L84 46 L98 100 Z" />
        <path d="M92 100 L104 60 L116 100 Z" />
        <path d="M50 100 L60 66 L70 100 Z" />
        <path d="M300 100 L310 70 L320 100 Z" />
        <path d="M318 100 L330 58 L342 100 Z" />
        <path d="M960 100 L972 62 L984 100 Z" />
        <path d="M980 100 L994 44 L1008 100 Z" />
        <path d="M1004 100 L1014 68 L1024 100 Z" />
      </g>
      </g>
    </>
  )
}

const ART: Record<string, () => React.ReactElement> = {
  'mill-valley': MillValley,
}

export default function TownArt({ townSlug }: { townSlug: string }) {
  const Drawing = ART[townSlug]
  if (!Drawing) return null
  return (
    <svg className={s.townArt} viewBox="0 36 1100 64" preserveAspectRatio="xMidYMax slice" aria-hidden="true" focusable="false">
      <Drawing />
    </svg>
  )
}

// A small drawing above the town name — Townstir's personality without
// depending on event photos. One drawing per town; towns without one show nothing.
// The SVG is a wide, shallow band (viewBox 1100 × 64, y 36–100) cropped from the
// center on narrow screens (preserveAspectRatio "xMidYMax slice"), so the key
// shapes sit in the middle.
//
// Mill Valley: stand-in until an illustrator's drawing exists — Mt. Tamalpais's
// ridge with its double summit, a band of fog, and redwood groves.

import s from './calendar.module.css'

const DARK = '#2E6B47'
const MID = '#4F8A63'

/** A redwood: narrow, tiered, slightly ragged silhouette with a short trunk. */
function redwood(cx: number, top: number, w: number, tiers = 5) {
  const base = 100
  const trunk = 4
  const crownBottom = base - trunk
  const h = crownBottom - top
  const right: string[] = []
  const left: string[] = []
  for (let i = 1; i <= tiers; i++) {
    const y = top + (h * i) / tiers
    const out = (w / 2) * (0.35 + 0.65 * (i / tiers))
    const inner = out * 0.55
    right.push(`L${cx + out} ${y}`)
    left.unshift(`L${cx - out} ${y}`)
    if (i < tiers) {
      right.push(`L${cx + inner} ${y - 1}`)
      left.unshift(`L${cx - inner} ${y - 1}`)
    }
  }
  const tw = Math.max(1.5, w * 0.08)
  return [
    `M${cx} ${top}`, ...right,
    `L${cx + tw} ${crownBottom} L${cx + tw} ${base} L${cx - tw} ${base} L${cx - tw} ${crownBottom}`,
    ...left, 'Z',
  ].join(' ')
}

function Grove({ trees }: { trees: [number, number, number, string][] }) {
  return <>{trees.map(([cx, top, w, color], i) => <path key={i} d={redwood(cx, top, w)} fill={color} />)}</>
}

function MillValley() {
  return (
    <>
      {/* Far hills, palest */}
      <path d="M0 86 C120 82 220 78 300 76 C360 74 380 70 420 66 L420 100 L0 100 Z M700 74 C780 70 860 66 940 68 C1010 70 1060 74 1100 76 L1100 100 L700 100 Z" fill="#EAF2EC" />
      {/* Mt. Tam — long ridge rising to its double summit */}
      <path d="M0 90 C150 87 300 81 400 70 C450 65 478 56 506 48 C518 44 528 45 536 50 C544 55 552 54 562 49 C574 43 588 45 602 52 C650 68 760 77 900 83 C980 86 1050 88 1100 88 L1100 100 L0 100 Z" fill="#D6E7DB" />
      <path d="M0 90 C150 87 300 81 400 70 C450 65 478 56 506 48 C518 44 528 45 536 50 C544 55 552 54 562 49 C574 43 588 45 602 52 C650 68 760 77 900 83 C980 86 1050 88 1100 88" fill="none" stroke="#86AF94" strokeWidth="1.4" strokeLinecap="round" />
      {/* Fog drifting along the flank */}
      <path d="M360 76 C400 72 440 73 470 70 C500 67 520 70 548 68 C580 66 610 70 650 72 C680 74 700 76 720 76 C680 79 600 78 540 78 C470 78 410 80 360 76 Z" fill="#FFFFFF" opacity="0.85" />
      <path d="M600 81 C640 79 690 80 740 82 C700 84 650 84 600 81 Z" fill="#FFFFFF" opacity="0.7" />
      {/* Nearer hills */}
      <path d="M0 95 C200 91 400 92 560 95 C720 98 900 91 1100 95 L1100 100 L0 100 Z" fill="#BCD6C3" />
      {/* Redwood groves */}
      <Grove trees={[
        [62, 62, 14, MID], [80, 52, 18, DARK], [98, 64, 13, DARK], [114, 70, 11, MID],
        [312, 72, 11, MID], [326, 62, 14, DARK], [340, 74, 10, MID],
        [968, 70, 11, MID], [984, 56, 17, DARK], [1002, 64, 14, DARK], [1018, 72, 10, MID],
      ]} />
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

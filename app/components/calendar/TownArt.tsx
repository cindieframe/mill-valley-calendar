// A town's landmark, drawn as one solid silhouette sitting on the double rule
// under the town name (computer screens only — phones show no drawing, so no
// text ever sits on top of it). One drawing per town; towns without one show
// nothing and the masthead is simply shorter.
//
// Mill Valley: Mt. Tamalpais as seen from town — the long ridge, West and
// Middle Peaks, East Peak — with a small redwood grove. Stand-in until an
// illustrator's drawing exists; keep the same box (640 × 120) and colors.

import s from './calendar.module.css'

const MID = '#2E6B47'  // mountain — Townstir green
const DARK = '#1F4A33' // redwoods — logo green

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

const TAM = 'M0 120 C70 118 125 94 170 80 C200 72 222 60 240 54 C248 51 254 52 262 57 C270 61 278 60 288 53 C298 46 308 45 318 51 C326 56 334 56 344 48 C356 38 366 30 374 27 C378 25.5 381 25.5 384 27 C392 29 400 34 412 44 C436 62 470 76 520 86 C560 94 600 98 640 100 L640 120 Z'

function MillValley() {
  return (
    <>
      <path d={TAM} fill={MID} />
      {/* redwoods: drawn on the 0–100 grid, moved down so they stand on the rule */}
      <g transform="translate(-40 20)">
        <Grove trees={[[560, 48, 20, DARK], [582, 34, 24, DARK], [604, 52, 18, DARK], [620, 60, 14, DARK]]} />
      </g>
    </>
  )
}

// A drawing per town, falling back to one per county. Mt Tam belongs to all of
// Marin (Cindie, Dec 13), so every Marin town — and the Marin-wide page — uses it.
const ART: Record<string, () => React.ReactElement> = {
  'mill-valley': MillValley,
}
const COUNTY_ART: Record<string, () => React.ReactElement> = {
  marin: MillValley,
}

function drawingFor(townSlug: string, county?: string | null) {
  return ART[townSlug] || COUNTY_ART[(county || '').toLowerCase()] || COUNTY_ART[townSlug]
}

/** True when the town has a drawing (the masthead leaves room for it). */
export function hasTownArt(townSlug: string, county?: string | null) {
  return !!drawingFor(townSlug, county)
}

export default function TownArt({ townSlug, county }: { townSlug: string; county?: string | null }) {
  const Drawing = drawingFor(townSlug, county)
  if (!Drawing) return null
  return (
    <svg className={s.townArt} viewBox="0 0 640 120" preserveAspectRatio="xMaxYMax meet" aria-hidden="true" focusable="false">
      <Drawing />
    </svg>
  )
}

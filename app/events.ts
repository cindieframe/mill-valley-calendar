// Shaping and sorting for calendar events. The data itself is loaded on the
// server by app/lib/calendarData.ts.

function timeTo24(t: string): string {
  if (!t) return '99:99'
  const m = t.match(/(\d+):(\d+)\s*(AM|PM)/i)
  if (!m) return '99:99'
  let h = parseInt(m[1])
  const min = m[2]
  const ampm = m[3].toUpperCase()
  if (ampm === 'PM' && h !== 12) h += 12
  if (ampm === 'AM' && h === 12) h = 0
  return `${h.toString().padStart(2, '0')}:${min}`
}

function normalizeTime(t: string): string {
  if (!t) return t
  const m = t.match(/(\d+)(?::(\d+))?\s*(AM|PM)/i)
  if (!m) return t
  const h = m[1]
  const min = m[2] || '00'
  const ampm = m[3].toUpperCase()
  return `${h}:${min} ${ampm}`
}

type EventRowData = { date: string; time?: string | null; category?: string | null }

// Splits the category list and normalizes times, then sorts by date and time.
export function shapeEvents<T extends EventRowData>(data: T[]) {
  return data
    .map(ev => ({
      ...ev,
      cats: ev.category ? ev.category.split(',').map(c => c.trim()) : [],
      time: ev.time ? normalizeTime(ev.time) : ev.time,
    }))
    .sort((a, b) => {
      if (a.date !== b.date) return a.date.localeCompare(b.date)
      return timeTo24(a.time || '').localeCompare(timeTo24(b.time || ''))
    })
}

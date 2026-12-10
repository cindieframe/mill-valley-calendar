// app/[town]/page.tsx — the town calendar (/mill-valley, /marin, …).
// Rendered on the server and cached; see ./calendarPage.tsx.

import { CalendarPage, calendarMetadata, townStaticParams, type TownParams } from './calendarPage'

export const revalidate = 600
export const generateStaticParams = townStaticParams

export async function generateMetadata({ params }: TownParams) {
  return calendarMetadata((await params).town, 'all')
}

export default async function TownCalendar({ params }: TownParams) {
  return <CalendarPage slug={(await params).town} view="all" />
}

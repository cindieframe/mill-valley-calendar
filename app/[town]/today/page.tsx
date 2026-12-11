// app/[town]/today/page.tsx — today's events (/mill-valley/today).
// Its own page and title so "things to do in Mill Valley today" can find it.
// Rendered on the server and cached; see ../calendarPage.tsx.

import { CalendarPage, calendarMetadata, type TownParams } from '../calendarPage'

export const revalidate = 600
// Built on first visit (then cached), not at deploy, to keep deploys light.
export async function generateStaticParams() { return [] }

export async function generateMetadata({ params }: TownParams) {
  return calendarMetadata((await params).town, 'today')
}

export default async function TownToday({ params }: TownParams) {
  return <CalendarPage slug={(await params).town} view="today" />
}

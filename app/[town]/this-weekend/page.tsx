// app/[town]/this-weekend/page.tsx — this weekend's events (/mill-valley/this-weekend).
// Its own page and title so "things to do in Mill Valley this weekend" can find it.
// Rendered on the server and cached; see ../calendarPage.tsx.

import { CalendarPage, calendarMetadata, townStaticParams, type TownParams } from '../calendarPage'

export const revalidate = 600
export const generateStaticParams = townStaticParams

export async function generateMetadata({ params }: TownParams) {
  return calendarMetadata((await params).town, 'weekend')
}

export default async function TownWeekend({ params }: TownParams) {
  return <CalendarPage slug={(await params).town} view="weekend" />
}

// Auto-moderation: titles matching these patterns are rejected automatically
// Add new patterns here as needed — applies to both iCal and AI extract pipelines

const BLOCKED_TITLE_PATTERNS = [
  /\bboard meeting\b/i,
  /\bcommittee meeting\b/i,
  /\bbusiness meeting\b/i,
  /\bstaff meeting\b/i,
  /\badvisory meeting\b/i,
  /\bobserved\b/i,
  /\boffice closed\b/i,
  /\bholiday closure\b/i,
    /\bboard of directors\b/i,
  /\bboard of trustees\b/i,
  /\bcommission meeting\b/i,
  /\bmonthly meeting\b/i,
  // Dec 13: wording variants that slipped through ("Arts Commission Regular Meeting")
  /\b(?:commission|council|board|committee)\s+(?:regular|special)\s+meeting\b/i,
  /\bcouncil meeting\b/i,
  /\bboard of supervisors\b/i,
  // Dec 16: holidays and closures listed on city/library calendars — not events.
  /\blegal holiday\b/i,
  /\b(?:offices?|library|libraries|city hall|facilities|branches)\s+(?:is\s+|are\s+|will be\s+)?closed\b/i,
  /^\s*closed\b/i,
  /\bclosed\s+(?:for|in observance|today|on)\b/i,
  // Dec 16: private bookings on community-center calendars ("PRIVATE RENTAL | name").
  /\bprivate\s+(?:rental|event|party|booking|function|reservation)\b/i,
  /\bfacility\s+rental\b/i,
  /\b(?:room|hall)\s+(?:is\s+)?(?:rented|reserved|booked)\b/i,
  // Close-but-unsure titles (study session, public hearing, …) are held for review
  // instead — see app/lib/approval.ts.

]

export const AUTO_REJECT_NOTE = 'Auto-rejected: administrative event not suitable for public calendar.'

export function shouldAutoReject(title: string): boolean {
  if (!title) return false
  return BLOCKED_TITLE_PATTERNS.some(pattern => pattern.test(title))
}

// A title that is only a holiday's name ("Martin Luther King Day", "New Year's Eve").
// Not rejected — a business's "New Years" can be its New Year's Eve dinner (Pelican Inn,
// Dec 16) — but held for a person to check (app/lib/approval.ts).
const HOLIDAY_NAME_ONLY = /^\s*(?:new year['’]?s(?: day| eve)?|martin luther king(?: jr\.?)?(?:['’]s birthday| day)?|mlk(?: jr\.?)? day|presidents['’]? day|washington['’]?s birthday|lincoln['’]?s birthday|cesar ch[aá]vez day|memorial day|juneteenth|independence day|fourth of july|4th of july|labor day|indigenous peoples['’]? day|columbus day|veterans['’]? day|thanksgiving(?: day| holiday)?|day after thanksgiving|christmas(?: day| eve)?|holiday)(?:\s*(?:holiday|\(observed\)|observed))?\s*[.!]?\s*$/i

export function isHolidayNameOnly(title: string): boolean {
  return HOLIDAY_NAME_ONLY.test(title || '')
}

// ── Special public events only (Cindie, Dec 16) ──────────────────────────────
// Townstir lists special public events. Ongoing classes people sign up or pay for
// (recreation and fitness classes, courses, leagues, camps) and regular meetings of
// clubs and troops (Cub Scouts, Rotary) are rejected on arrival. One-time workshops,
// free drop-in programs (library storytime, tech help, book clubs) and drop-in kids'
// sessions stay. The AI that categorizes each event answers this too (no extra call).
// Dec 17: drink specials, happy hours and other promotions ("$1 off pints every
// Thursday") aren't events either — kind "promo".

export type EventKind = 'event' | 'class' | 'club' | 'promo'

export const NOT_SPECIAL_NOTE = 'Auto-rejected: ongoing class or club meeting — Townstir lists special public events.'
export const PROMO_NOTE = 'Auto-rejected: drink special or promotion — Townstir lists special public events.'

/** The rejected note for a kind that isn't listed. */
export function notSpecialNote(kind: EventKind): string {
  return kind === 'promo' ? PROMO_NOTE : NOT_SPECIAL_NOTE
}

/** Text for AI prompts that classify an event's kind. */
export function kindPromptGuide(): string {
  return `KIND — what sort of listing this is (one word):
- event: a special or one-time public event (performance, talk, festival, market, fundraiser, tour, a one-time workshop anyone can attend), or a free drop-in public program (library storytime, tech help, book club, drop-in kids' art session).
- class: part of an ongoing class, course or program people sign up or pay for — weekly fitness classes (yoga, Zumba, pilates, boot camp, tai chi), swim or sports lessons, recreation-department class series, multi-week courses, sports leagues and practices, camps.
- club: a regular meeting of a club, troop or group mainly for its own members (Cub Scouts, Girl Scouts, Rotary, Kiwanis, a club's monthly meeting).
- promo: a drink special, happy hour, discount, sale or "the game is on" night at a bar, brewery, winery or shop — a promotion, not an event. (Live music, trivia, a tasting with a guest winemaker or a comedy night there is an event.)
When unsure, answer event.`
}

export function cleanKind(value: unknown): EventKind {
  const v = String(value || '').toLowerCase().trim()
  return v.startsWith('class') ? 'class' : v.startsWith('club') ? 'club' : v.startsWith('promo') ? 'promo' : 'event'
}

export function isNotSpecial(kind: EventKind | null | undefined): boolean {
  return kind === 'class' || kind === 'club' || kind === 'promo'
}


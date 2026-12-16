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
  // A title that is only a holiday's name ("Martin Luther King Day", "Thanksgiving",
  // "New Year's Eve"). Titles with more in them ("New Year's Eve Dinner at Pelican Inn") stay.
  /^\s*(?:new year['’]?s(?: day| eve)?|martin luther king(?: jr\.?)?(?:['’]s birthday| day)?|mlk(?: jr\.?)? day|presidents['’]? day|washington['’]?s birthday|lincoln['’]?s birthday|cesar ch[aá]vez day|memorial day|juneteenth|independence day|fourth of july|4th of july|labor day|indigenous peoples['’]? day|columbus day|veterans['’]? day|thanksgiving(?: day| holiday)?|day after thanksgiving|christmas(?: day| eve)?|holiday)(?:\s*(?:holiday|\(observed\)|observed))?\s*[.!]?\s*$/i,
  // Close-but-unsure titles (study session, public hearing, …) are held for review
  // instead — see app/lib/approval.ts.

]

export const AUTO_REJECT_NOTE = 'Auto-rejected: administrative event not suitable for public calendar.'

export function shouldAutoReject(title: string): boolean {
  if (!title) return false
  return BLOCKED_TITLE_PATTERNS.some(pattern => pattern.test(title))
}
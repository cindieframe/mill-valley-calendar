// Fetches an org's feed or page. Some sites (WordPress security plugins,
// Cloudflare) refuse requests that don't look like a browser, so if the
// Townstir user agent is refused, retry once as a regular browser.
// Server-only; used by iCal / Squarespace imports and the 6-hour sync.

const TOWNSTIR_UA = 'Mozilla/5.0 (compatible; Townstir/1.0; +https://www.townstir.com)'
const BROWSER_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36'

export type FetchResult =
  | { ok: true; text: string }
  | { ok: false; problem: string }   // plain-English reason, for error messages

export async function fetchSource(url: string, timeoutMs = 20000): Promise<FetchResult> {
  let problem = ''
  for (const userAgent of [TOWNSTIR_UA, BROWSER_UA]) {
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': userAgent, Accept: 'text/calendar, text/html, */*' },
        signal: AbortSignal.timeout(timeoutMs),
      })
      if (res.ok) return { ok: true, text: await res.text() }
      problem = res.status === 404
        ? 'the address was not found (404) — check the URL'
        : res.status === 403 || res.status === 401
          ? `the site refused access (${res.status})`
          : `the site answered ${res.status}`
      // A 404 won't change with a different user agent.
      if (res.status === 404) break
    } catch (err) {
      const name = err instanceof Error ? err.name : ''
      problem = name === 'TimeoutError' || name === 'AbortError'
        ? 'the site took too long to respond'
        : 'the site refused the connection'
    }
  }
  return { ok: false, problem }
}

// HTML character codes (&nbsp; &amp; &#8217; …) → plain text. Used for page text and
// for every imported title, so titles never show codes like "Ceramics&nbsp;Center".

export function decodeEntities(s: string): string {
  return s
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#0?39;|&apos;|&rsquo;|&lsquo;/gi, "'")
    .replace(/&ldquo;|&rdquo;/gi, '"')
    .replace(/&ndash;/gi, '–')
    .replace(/&mdash;/gi, '—')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCharCode(parseInt(n, 16)))
    .replace(/\u00a0/g, ' ')
}

/** An imported title: codes decoded, extra spaces removed. */
export function cleanTitle(title: string): string {
  return decodeEntities(decodeEntities(title || ''))   // twice: some sites encode twice (&amp;nbsp;).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
}

import type { MetadataRoute } from 'next'

// Search engines and AI assistants (Googlebot, OAI-SearchBot, etc.) may read the
// public calendar. Admin, org dashboards and APIs are off-limits.
export default function robots(): MetadataRoute.Robots {
  return {
    rules: [{ userAgent: '*', allow: '/', disallow: ['/admin', '/api/', '/org/dashboard', '/org/login', '/org/signup', '/auth/'] }],
    sitemap: 'https://www.townstir.com/sitemap.xml',
    host: 'https://www.townstir.com',
  }
}

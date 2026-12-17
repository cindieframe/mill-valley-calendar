import { redirect } from 'next/navigation'

// Old landing-page test (replaced by the homepage at /, Dec 10, 2026). It read
// events straight from the browser, which is closed off since Dec 17, so it now
// sends visitors to the real homepage. Earlier version: git history.
export default function OldLandingPage() {
  redirect('/')
}

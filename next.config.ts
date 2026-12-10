import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // The new calendar was previewed at /<town>/preview before the switch-over (Dec 2026).
  async redirects() {
    return [{ source: '/:town/preview', destination: '/:town', permanent: true }];
  },
};

export default nextConfig;

import { join } from 'node:path';
import type { NextConfig } from 'next';

const allowedDevOrigins = (process.env.ALLOWED_DEV_ORIGINS || '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

const nextConfig: NextConfig = {
  // Standalone output is used by the multi-arch container image.
  output: 'standalone',
  // Don't advertise the framework/version in the X-Powered-By response header.
  poweredByHeader: false,
  outputFileTracingRoot: join(process.cwd(), '../..'),
  // Allow remote/NAT public access during development via env: ALLOWED_DEV_ORIGINS=host1,host2
  ...(allowedDevOrigins.length ? { allowedDevOrigins } : {}),
  // Allow isolated verification builds when a dev server owns the default .next dir.
  ...(process.env.IZANDESK_DIST_DIR ? { distDir: process.env.IZANDESK_DIST_DIR } : {}),
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=(self)' },
          { key: 'Content-Security-Policy', value: "frame-ancestors 'self'" },
        ],
      },
    ];
  },
  async rewrites() {
    const api = process.env.INTERNAL_API_URL || 'http://localhost:4000';
    return [
      {
        source: '/api/:path*',
        destination: `${api}/api/:path*`,
      },
    ];
  },
};

export default nextConfig;

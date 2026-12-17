import type { NextConfig } from "next";

/**
 * Security headers. They apply on Vercel (VERCEL=1) and whenever SECURE_HEADERS=1, so local development and
 * tests aren't affected unless asked. Test locally with: SECURE_HEADERS=1 npm run build && npm start
 */
const secure = process.env.VERCEL === "1" || process.env.SECURE_HEADERS === "1";

/** Origin of the Supabase Realtime server the browser talks to (https -> wss, http -> ws). */
function realtimeOrigins(): string[] {
  // SUPABASE_URL is preferred; NEXT_PUBLIC_SUPABASE_URL still works for older setups.
  const raw = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
  if (!raw) return [];
  try {
    const u = new URL(raw);
    const ws = u.protocol === "https:" ? "wss:" : "ws:";
    return [u.origin, `${ws}//${u.host}`];
  } catch {
    return [];
  }
}

const csp = [
  "default-src 'self'",
  // Next.js adds small inline scripts/styles; everything else must come from this site.
  // YouTube's free embedded player for "Watch a link together" (loaded only when someone uses it).
  "script-src 'self' 'unsafe-inline' https://www.youtube.com https://s.ytimg.com",
  "frame-src https://www.youtube-nocookie.com https://www.youtube.com",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https://i.ytimg.com",
  "media-src 'self' blob:",
  ["connect-src 'self'", ...realtimeOrigins()].join(" "),
  "worker-src 'self'",
  "manifest-src 'self'",
  "font-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  // Never publish source maps: the browser gets minified code only.
  productionBrowserSourceMaps: false,
  async headers() {
    const base = [
      // Let this site (and only this site) ask for camera, mic and screen capture; nothing else.
      {
        key: "Permissions-Policy",
        value: "camera=(self), microphone=(self), display-capture=(self), geolocation=(), payment=(), usb=(), interest-cohort=()",
      },
    ];
    if (!secure) return [{ source: "/(.*)", headers: base }];
    return [
      {
        source: "/(.*)",
        headers: [
          ...base,
          { key: "Content-Security-Policy", value: csp },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          // The room link is the secret: never leak it in a Referer header when someone taps another link.
          { key: "Referrer-Policy", value: "no-referrer" },
          { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
          { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
        ],
      },
      {
        // Rooms are private: keep them out of search engines and caches.
        source: "/room/:path*",
        headers: [
          { key: "X-Robots-Tag", value: "noindex, nofollow, noarchive" },
          { key: "Cache-Control", value: "no-store" },
        ],
      },
    ];
  },
};

export default nextConfig;

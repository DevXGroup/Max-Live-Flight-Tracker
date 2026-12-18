import type { NextConfig } from "next";

const isDev = process.env.NODE_ENV !== "production";

// Next inlines its bootstrap scripts, so script-src needs 'unsafe-inline' without a
// nonce proxy. Map tiles come from OpenStreetMap; marker icons and globe textures
// from unpkg. Dev mode also needs 'unsafe-eval' for React refresh.
export const contentSecurityPolicy = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https://tile.openstreetmap.org https://unpkg.com",
  "font-src 'self' data:",
  `connect-src 'self' https://unpkg.com${isDev ? " ws: http://localhost:*" : ""}`,
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  ...(isDev ? [] : ["upgrade-insecure-requests"]),
].join("; ");

export const securityHeaders = Object.entries({
  "Content-Security-Policy": contentSecurityPolicy,
  "X-Frame-Options": "DENY",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
}).map(([key, value]) => ({ key, value }));

const nextConfig: NextConfig = {
  // Allow the dev server to serve its internal assets (HMR, chunks) to
  // devices hitting it over the LAN, e.g. a phone at http://192.168.x.x:3000.
  // Without this, Next 16 treats the LAN origin as cross-origin in dev, blocks
  // those requests, and the page never hydrates — so forms silently reload
  // instead of running their handlers. Dev-only; ignored in production builds.
  allowedDevOrigins: ["192.168.1.229", "192.168.1.0/24"],
  poweredByHeader: false,
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
};

export default nextConfig;

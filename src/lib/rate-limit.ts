// Fixed-window request limiter keyed by client IP.
// Per process only: each serverless instance keeps its own counts, so the real
// ceiling across Vercel is this limit times the number of warm instances. A shared
// limit needs a Vercel Firewall rate rule or a shared store (BACKLOG `shared-rate-limit`).

export type RateLimitResult = { ok: true } | { ok: false; retryAfterSeconds: number };

export type RateLimiter = (key: string, now?: number) => RateLimitResult;

export function createRateLimiter({ limit, windowMs, maxKeys = 5_000 }: { limit: number; windowMs: number; maxKeys?: number }): RateLimiter {
    const windows = new Map<string, { start: number; count: number }>();
    return (key, now = Date.now()) => {
        const current = windows.get(key);
        if (!current || now - current.start >= windowMs) {
            if (!current && windows.size >= maxKeys) {
                // Drop expired windows first, then the oldest entry, so memory stays bounded.
                for (const [k, w] of windows) if (now - w.start >= windowMs) windows.delete(k);
                if (windows.size >= maxKeys) windows.delete(windows.keys().next().value as string);
            }
            // Delete first so a renewed window moves to the end and is evicted last.
            windows.delete(key);
            windows.set(key, { start: now, count: 1 });
            return { ok: true };
        }
        if (current.count >= limit) {
            return { ok: false, retryAfterSeconds: Math.max(1, Math.ceil((current.start + windowMs - now) / 1000)) };
        }
        current.count += 1;
        return { ok: true };
    };
}

/** Client IP as Vercel reports it. `x-real-ip` and the first `x-forwarded-for` hop are set by Vercel's edge. */
export function clientKey(headers: Pick<Headers, 'get'>): string {
    const real = headers.get('x-real-ip')?.trim();
    if (real) return real;
    const forwarded = headers.get('x-forwarded-for')?.split(',')[0]?.trim();
    return forwarded || 'unknown';
}

// 20 lookups a minute per IP is far above what the page needs (one lookup plus a
// refresh every 30 s while a flight is open) and stops scripted quota burning.
export const FLIGHT_LOOKUP_LIMIT = 20;
export const FLIGHT_LOOKUP_WINDOW_MS = 60_000;

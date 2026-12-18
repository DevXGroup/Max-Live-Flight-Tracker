import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { clientKey, createRateLimiter, FLIGHT_LOOKUP_LIMIT } from '../src/lib/rate-limit';
import nextConfig from '../next.config';

// Compiled to .tmp/test-build/tests, so the repo root is three levels up.
const repoRoot = join(__dirname, '..', '..', '..');

test('the public debug route /api/test is gone', () => {
    assert.equal(existsSync(join(repoRoot, 'src/app/api/test/route.ts')), false);
});

test('flight lookups are limited per client and recover after the window', () => {
    const limit = createRateLimiter({ limit: 3, windowMs: 60_000 });
    const t0 = 1_000_000;
    for (let i = 0; i < 3; i++) assert.deepEqual(limit('1.2.3.4', t0 + i), { ok: true });
    const blocked = limit('1.2.3.4', t0 + 10_000);
    assert.equal(blocked.ok, false);
    assert.equal(!blocked.ok && blocked.retryAfterSeconds, 50);
    assert.deepEqual(limit('5.6.7.8', t0 + 10_000), { ok: true }, 'other clients are not affected');
    assert.deepEqual(limit('1.2.3.4', t0 + 60_000), { ok: true }, 'a new window opens');
    assert.ok(FLIGHT_LOOKUP_LIMIT >= 5 && FLIGHT_LOOKUP_LIMIT <= 60);
});

test('limiter memory stays bounded', () => {
    const limit = createRateLimiter({ limit: 1, windowMs: 60_000, maxKeys: 2 });
    limit('a', 0); limit('b', 0); limit('c', 0);
    assert.deepEqual(limit('a', 1), { ok: true }, 'oldest key was evicted');
});

test('a renewed window is not evicted before older ones', () => {
    const limit = createRateLimiter({ limit: 1, windowMs: 1_000, maxKeys: 2 });
    limit('a', 0); limit('b', 500);
    limit('a', 1_000); // a renews and is now the newest
    assert.equal(limit('a', 1_001).ok, false, 'a is blocked in its new window');
    limit('c', 1_200); // full: evicts the oldest live window (b), not a
    assert.equal(limit('a', 1_300).ok, false, 'a keeps its count');
});

test('client key prefers the Vercel client IP headers', () => {
    const h = (o: Record<string, string>) => ({ get: (k: string) => o[k] ?? null });
    assert.equal(clientKey(h({ 'x-real-ip': '9.9.9.9', 'x-forwarded-for': '1.1.1.1' })), '9.9.9.9');
    assert.equal(clientKey(h({ 'x-forwarded-for': '1.1.1.1, 10.0.0.1' })), '1.1.1.1');
    assert.equal(clientKey(h({})), 'unknown');
});

test('every page gets the standard security headers', async () => {
    assert.ok(nextConfig.headers, 'next.config defines headers()');
    const rules = await nextConfig.headers!();
    const all = rules.find(r => r.source === '/:path*');
    assert.ok(all, 'a catch-all header rule exists');
    const get = (k: string) => all!.headers.find(h => h.key.toLowerCase() === k.toLowerCase())?.value;
    assert.equal(get('X-Content-Type-Options'), 'nosniff');
    assert.equal(get('X-Frame-Options'), 'DENY');
    assert.equal(get('Referrer-Policy'), 'strict-origin-when-cross-origin');
    const csp = get('Content-Security-Policy') ?? '';
    assert.match(csp, /frame-ancestors 'none'/);
    assert.match(csp, /object-src 'none'/);
    assert.match(csp, /img-src [^;]*https:\/\/tile\.openstreetmap\.org/);
});

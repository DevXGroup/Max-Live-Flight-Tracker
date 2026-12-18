import { NextRequest, NextResponse } from 'next/server';
import { FlightLookupError } from '@/lib/flight-types';
import { getFlightDataServer } from '@/lib/flight-server';
import { clientKey, createRateLimiter, FLIGHT_LOOKUP_LIMIT, FLIGHT_LOOKUP_WINDOW_MS } from '@/lib/rate-limit';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

const limitLookups = createRateLimiter({ limit: FLIGHT_LOOKUP_LIMIT, windowMs: FLIGHT_LOOKUP_WINDOW_MS });

export async function GET(request: NextRequest) {
    const limited = limitLookups(clientKey(request.headers));
    if (!limited.ok) {
        return NextResponse.json(
            { error: 'Too many lookups. Please wait a minute and try again.', code: 'RATE_LIMITED' },
            { status: 429, headers: { 'Cache-Control': 'private, no-store', 'Retry-After': String(limited.retryAfterSeconds) } },
        );
    }
    const flightNumber = request.nextUrl.searchParams.get('flightNumber') ?? '';
    try {
        const data = await getFlightDataServer(flightNumber);
        return NextResponse.json(data, { headers: { 'Cache-Control': 'private, no-store' } });
    } catch (error) {
        if (error instanceof FlightLookupError) {
            const status = error.code === 'INVALID_FLIGHT' ? 400 : error.code === 'NOT_OBSERVED' ? 404 : 503;
            return NextResponse.json({ error: error.message, code: error.code }, { status, headers: { 'Cache-Control': 'private, no-store' } });
        }
        return NextResponse.json({ error: 'Flight lookup failed. Please try again.' }, { status: 503, headers: { 'Cache-Control': 'private, no-store' } });
    }
}

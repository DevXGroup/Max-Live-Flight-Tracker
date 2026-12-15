import 'server-only';
import { FlightLookupError, type FlightStatus } from './flight-types';
import { CALLSIGN_ALIASES, callsignMatches, emptyFlight, missingFlightFields, normalizeAircraft, normalizeFlightNumber, parseAdsbSnapshot, positionFitsRoute, progressFromPosition, providerLocalTimeToUtc, remainingTimeFromEstimate, remainingTimeFromSpeed, selectAircraft, withPosition, type AdsbAircraft, type PositionSnapshot } from './flight-normalize';
import { getCallsignRouteCodes, getReferenceAirport, getReferenceRoute, getReferenceRouteForFlight } from './flight-route-reference';
import { getAirlineName } from './utils';
import { getAirportCoords, icaoToIata, interpolatePosition } from './airports';

const REQUEST_TIMEOUT_MS = 3_000;
const POSITION_DEADLINE_MS = 9_000;
const CACHE_TTL_MS = 15_000;
const MAX_CACHE_ENTRIES = 100;
const MAX_INFLIGHT_LOOKUPS = 8;
const NEGATIVE_CACHE_TTL_MS = 15_000;
const MAX_NEGATIVE_CACHE_ENTRIES = 100;
type CacheEntry = { value: FlightStatus; expiresAt: number };
type NegativeCacheEntry = { error: FlightLookupError; expiresAt: number };
const cache = new Map<string, CacheEntry>();
const inflight = new Map<string, Promise<FlightStatus>>();
const negativeCache = new Map<string, NegativeCacheEntry>();
const providerCooldowns = new Map<string, number>();

function timedFetch(url: string, init: RequestInit = {}, timeoutMs = REQUEST_TIMEOUT_MS) {
    return fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs), cache: 'no-store' });
}

function setCooldown(provider: string, retryAfter: string | null) {
    const seconds = retryAfter && /^\d+(?:\.\d+)?$/.test(retryAfter)
        ? Number(retryAfter)
        : retryAfter ? (Date.parse(retryAfter) - Date.now()) / 1000 : 15;
    const until = Date.now() + Math.min(60_000, Math.max(1_000, (Number.isFinite(seconds) ? seconds : 15) * 1000));
    providerCooldowns.set(provider, Math.max(until, providerCooldowns.get(provider) ?? 0));
}

async function fetchAdsb(provider: string, callsign: string, timeoutMs: number) {
    const urls: Record<string, string> = {
        'adsb.lol': `https://api.adsb.lol/v2/callsign/${encodeURIComponent(callsign)}`,
        'adsb.fi': `https://opendata.adsb.fi/api/v2/callsign/${encodeURIComponent(callsign)}`,
        'airplanes.live': `https://api.airplanes.live/v2/callsign/${encodeURIComponent(callsign)}`,
    };
    const url = urls[provider];
    if (!url) return { now: Date.now(), ac: [] };
    if (provider === 'adsb.fi') {
        const asked = Date.now();
        if (!(await adsbFiSlot(timeoutMs - 500))) throw new Error('position provider busy');
        timeoutMs -= Date.now() - asked; // waiting for the slot spends the same budget
    }
    const response = await timedFetch(url, { headers: { Accept: 'application/json' } }, timeoutMs);
    if (response.status === 429) {
        setCooldown(provider, response.headers.get('retry-after'));
        throw new Error('position provider unavailable');
    }
    if (!response.ok) throw new Error('position provider unavailable');
    const json: unknown = await response.json();
    const snapshot = parseAdsbSnapshot(json);
    if (!snapshot) throw new Error('position provider returned invalid data');
    return snapshot;
}

/**
 * adsb.lol first; adsb.fi is the automatic backup when adsb.lol fails or rate-limits
 * (owner decision 2026-12-15: low-traffic, free, mostly personal use). airplanes.live only on opt-in.
 */
function providers(): string[] {
    const allowed = new Set(['airplanes.live']);
    const opted = (process.env.FLIGHT_POSITION_PROVIDERS ?? '').split(',').map(x => x.trim()).filter(x => allowed.has(x));
    return ['adsb.lol', 'adsb.fi', ...opted];
}

// adsb.fi allows 1 request per second per IP. Callers take turns; spacing counts from the
// actual dispatch, the cooldown is rechecked after waiting, and a long wait is skipped.
// Per process only: separate serverless instances do not share this limiter.
let adsbFiLastDispatch = 0;
let adsbFiTurn: Promise<unknown> = Promise.resolve();
function adsbFiSlot(maxWaitMs: number): Promise<boolean> {
    const turn = adsbFiTurn.then(async () => {
        const wait = adsbFiLastDispatch + 1_100 - Date.now();
        if (wait > Math.min(1_500, maxWaitMs)) return false;
        if (wait > 0) await new Promise(resolve => setTimeout(resolve, wait));
        if ((providerCooldowns.get('adsb.fi') ?? 0) > Date.now()) return false;
        adsbFiLastDispatch = Date.now();
        return true;
    });
    adsbFiTurn = turn.catch(() => undefined);
    return turn;
}

function airlineFromCallsign(callsign: string): string | null {
    const match = callsign.match(/^([A-Z]{3}|[A-Z][A-Z0-9])\d/);
    if (!match) return null;
    const prefix = match[1];
    const iata = prefix.length === 3 ? CALLSIGN_ALIASES[prefix] : prefix;
    if (!iata) return null;
    const name = getAirlineName(iata);
    return name && name !== iata ? name : null;
}

async function getPosition(flightNumber: string) {
    const aliases = [flightNumber];
    const m = flightNumber.match(/^([A-Z]{3}|[A-Z][A-Z0-9]|[0-9][A-Z])(\d{1,4}[A-Z]?)$/);
    if (m && CALLSIGN_ALIASES[m[1]]) {
        const alternate = `${CALLSIGN_ALIASES[m[1]]}${m[2]}`;
        if (m[1].length === 2) aliases.unshift(alternate);
        else aliases.push(alternate);
    }
    const deadline = Date.now() + POSITION_DEADLINE_MS;
    let anySuccessful = false;
    for (const provider of providers()) {
        if ((providerCooldowns.get(provider) ?? 0) > Date.now()) continue;
        for (const query of aliases) {
            const remaining = deadline - Date.now();
            if (remaining <= 0) break;
            try {
                const snapshot = await fetchAdsb(provider, query, Math.min(REQUEST_TIMEOUT_MS, remaining));
                anySuccessful = true;
                const selected = selectAircraft(flightNumber, snapshot);
                if (selected) return { ...selected, provider };
            } catch (error) {
                if (error instanceof FlightLookupError && error.code === 'NOT_OBSERVED' && error.message.startsWith('More than one aircraft')) throw error;
                break;
            }
        }
        // A backup feed is for outages, not a second opinion: stop once one feed answered.
        if (anySuccessful) break;
    }
    if (!anySuccessful) throw new FlightLookupError('PROVIDERS_UNAVAILABLE', 'Live flight data is temporarily unavailable.');
    throw new FlightLookupError('NOT_OBSERVED', `No recent position was found for ${flightNumber}. This does not mean the flight is cancelled.`);
}

type AviationStackFlight = {
    flight_date?: string; flight_status?: string;
    flight?: { iata?: string | null; icao?: string | null; number?: string | null };
    airline?: { name?: string | null };
    departure?: Partial<AirportResult>;
    arrival?: Partial<AirportResult>;
    aircraft?: { registration?: string | null; iata?: string | null; icao?: string | null; icao24?: string | null };
};

const TIME_KEYS = ['scheduled', 'estimated', 'actual'] as const;
/** Rewrites AviationStack's local wall-clock times as true UTC instants. See providerLocalTimeToUtc. */
function withUtcTimes(flight: AviationStackFlight): AviationStackFlight {
    if (!flight || typeof flight !== 'object') return flight;
    const fix = (side?: Partial<AirportResult>) => {
        if (!side || typeof side !== 'object') return side;
        const out: Partial<AirportResult> = { ...side };
        for (const key of TIME_KEYS) if (out[key] != null) out[key] = providerLocalTimeToUtc(out[key], out.timezone);
        return out;
    };
    return { ...flight, departure: fix(flight.departure), arrival: fix(flight.arrival) };
}
type AirportResult = { airport?: string | null; iata?: string | null; icao?: string | null; terminal?: string | null; gate?: string | null; delay?: string | number | null; scheduled?: string | null; estimated?: string | null; actual?: string | null; timezone?: string | null; latitude?: number | null; longitude?: number | null };

function usableTime(v: unknown): string | null {
    if (typeof v !== 'string' || !/(Z|[+-]\d{2}:?\d{2})$/i.test(v)) return null;
    const date = new Date(v);
    return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}
function safeText(v: unknown, maxLength = 128): string | null {
    if (typeof v !== 'string') return null;
    const value = v.trim();
    return value && value.length <= maxLength ? value : null;
}
function airportLocalDate(instant: string, timezone: string): string | null {
    try {
        const parts = new Intl.DateTimeFormat('en-US', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(instant));
        const fields = Object.fromEntries(parts.map(part => [part.type, part.value]));
        return fields.year && fields.month && fields.day ? `${fields.year}-${fields.month}-${fields.day}` : null;
    } catch { return null; }
}

function scheduleTimes(flight: AviationStackFlight) {
    return {
        departure: usableTime(flight.departure?.scheduled),
        arrival: usableTime(flight.arrival?.actual) ?? usableTime(flight.arrival?.estimated) ?? usableTime(flight.arrival?.scheduled),
    };
}

type ScheduleSelection = { flight: AviationStackFlight; historicalFallback: boolean };

function chooseScheduleCandidate(flights: AviationStackFlight[], flightNumber: string, nowMs: number): ScheduleSelection | null {
    const prefix = flightNumber.match(/^([A-Z]{3}|[A-Z][A-Z0-9]|[0-9][A-Z])/);
    if (!prefix) return null;
    const param = prefix[1].length === 3 ? 'flight_icao' : 'flight_iata';
    const valid = flights.filter(flight => {
        const code = param === 'flight_icao' ? flight.flight?.icao : flight.flight?.iata;
        const zone = flight.departure?.timezone;
        const departure = usableTime(flight.departure?.scheduled);
        return typeof code === 'string' && callsignMatches(flightNumber, code)
            && typeof zone === 'string' && !!departure
            && flight.flight_date === airportLocalDate(departure, zone)
            && !!(flight.departure?.iata || flight.departure?.icao)
            && !!(flight.arrival?.iata || flight.arrival?.icao)
            && !!(usableTime(flight.arrival?.scheduled) || usableTime(flight.arrival?.estimated) || usableTime(flight.arrival?.actual));
    });
    if (!valid.length) return null;

    // An active record with a recent departure stays the current trip even if its estimate is stale. An actual arrival means it is complete.
    const active = valid.filter(flight => {
        if (flight.flight_status !== 'active') return false;
        const departure = usableTime(flight.departure?.scheduled);
        const actualArrival = usableTime(flight.arrival?.actual);
        return !!departure && !actualArrival && Date.parse(departure) >= nowMs - 36 * 60 * 60_000
            && Date.parse(departure) <= nowMs;
    });
    if (active.length === 1) return { flight: active[0], historicalFallback: false };
    if (active.length > 1) return null;

    const today = valid.filter(flight => {
        const zone = flight.departure?.timezone;
        return typeof zone === 'string' && flight.flight_date === airportLocalDate(new Date(nowMs).toISOString(), zone);
    });
    if (today.length === 1) return { flight: today[0], historicalFallback: false };
    if (today.length > 1) {
        const upcoming = today.filter(flight => {
            const dep = usableTime(flight.departure?.scheduled);
            return !!dep && Date.parse(dep) >= nowMs && ['scheduled', 'active'].includes(flight.flight_status ?? '');
        });
        return upcoming.length === 1 ? { flight: upcoming[0], historicalFallback: false } : null;
    }

    const nextDay = valid.filter(flight => {
        const dep = usableTime(flight.departure?.scheduled);
        return !!dep && Date.parse(dep) >= nowMs && Date.parse(dep) <= nowMs + 24 * 60 * 60_000;
    });
    if (nextDay.length === 1) return { flight: nextDay[0], historicalFallback: false };
    if (nextDay.length > 1) return null;

    const recentlyLanded = valid.filter(flight => {
        if (flight.flight_status !== 'landed') return false;
        const { arrival } = scheduleTimes(flight);
        return !!arrival && Date.parse(arrival) <= nowMs && Date.parse(arrival) >= nowMs - 24 * 60 * 60_000;
    });
    return recentlyLanded.length === 1 ? { flight: recentlyLanded[0], historicalFallback: true } : null;
}

async function airportFrom(v?: Partial<AirportResult>) {
    const validLatitude = typeof v?.latitude === 'number' && Number.isFinite(v.latitude) && v.latitude >= -90 && v.latitude <= 90 ? v.latitude : null;
    const validLongitude = typeof v?.longitude === 'number' && Number.isFinite(v.longitude) && v.longitude >= -180 && v.longitude <= 180 ? v.longitude : null;
    let latitude = validLatitude, longitude = validLongitude;
    let local: ReturnType<typeof getAirportCoords> = null;
    let airport = safeText(v?.airport, 160);
    let usedStandingData = false;
    if (latitude === null || longitude === null) {
        const iata = typeof v?.iata === 'string' && /^[A-Z]{3}$/i.test(v.iata)
            ? v.iata.toUpperCase()
            : typeof v?.icao === 'string' ? icaoToIata(v.icao) : null;
        if (iata) local = getAirportCoords(iata);
        latitude = local?.lat ?? null;
        longitude = local?.lng ?? null;
        airport ??= local?.name ?? null;
    }
    const icao = safeText(v?.icao, 4)?.toUpperCase();
    if ((latitude === null || longitude === null) && icao && /^[A-Z]{4}$/.test(icao)) {
        const reference = await getReferenceAirport(icao);
        if (reference && typeof reference.latitude === 'number' && typeof reference.longitude === 'number') {
            latitude = reference.latitude;
            longitude = reference.longitude;
            airport ??= reference.airport ?? null;
            usedStandingData = true;
        }
    }
    return { value: {
        airport,
        code: safeText(v?.iata, 4) ?? safeText(v?.icao, 4), terminal: safeText(v?.terminal, 32), gate: safeText(v?.gate, 32),
        scheduledTime: usableTime(v?.scheduled), estimatedTime: usableTime(v?.estimated), actualTime: usableTime(v?.actual), timezone: safeText(v?.timezone, 64),
        latitude, longitude,
    }, usedStandingData };
}

type ScheduleResult = { flight: Partial<FlightStatus>; historicalFallback: boolean; icao24: string | null; routeCodes: [string, string] | null };

async function getSchedule(flightNumber: string): Promise<ScheduleResult | null> {
    if (process.env.DATA_SOURCE !== 'aviationstack' && process.env.DATA_SOURCE !== 'hybrid') return null;
    const key = process.env.AVIATION_STACK_KEY;
    if (!key) return null;
    const prefix = flightNumber.match(/^([A-Z]{3}|[A-Z][A-Z0-9]|[0-9][A-Z])(\d{1,4}[A-Z]?)$/);
    if (!prefix) return null;
    const param = prefix[1].length === 3 ? 'flight_icao' : 'flight_iata';
    const url = new URL('https://api.aviationstack.com/v1/flights');
    url.searchParams.set('access_key', key);
    url.searchParams.set(param, flightNumber);
    try {
        const response = await timedFetch(url.toString(), { headers: { Accept: 'application/json' } });
        if (!response.ok) return null;
        const body = await response.json() as { data?: AviationStackFlight[] };
        const records = Array.isArray(body.data) ? body.data.map(withUtcTimes) : [];
        const selection = chooseScheduleCandidate(records, flightNumber, Date.now());
        if (!selection) return null;
        const flight = selection.flight;
        const aircraftCode = [flight.aircraft?.icao, flight.aircraft?.iata].find(value => typeof value === 'string' && /^[A-Z0-9]{2,4}$/i.test(value));
        const status = scheduleStatus(flight);
        const chosenArrival = usableTime(flight.arrival?.actual) ?? usableTime(flight.arrival?.estimated) ?? usableTime(flight.arrival?.scheduled);
        const isOlderCompletedRecord = flight.flight_status === 'landed' && !!chosenArrival
            && Date.now() - Date.parse(chosenArrival) > 6 * 60 * 60_000;
        const [departure, arrival] = await Promise.all([airportFrom(flight.departure), airportFrom(flight.arrival)]);
        return { flight: {
            flightDate: safeText(flight.flight_date, 16),
            airline: safeText(flight.airline?.name, 128),
            status,
            departure: departure.value, arrival: arrival.value,
            aircraft: { model: aircraftCode?.toUpperCase() ?? null, registration: safeText(flight.aircraft?.registration, 16), speed: null, altitude: null, heading: null },
            // Progress is unsupported without a provider position-history/progress field; never derive it from route geometry.
            liveData: { latitude: null, longitude: null, progress: null, remainingTime: remainingTimeFromEstimate(usableTime(flight.arrival?.estimated), status) },
            dataSources: { position: null, route: null, schedule: 'aviationstack' },
            dataQuality: {
                positionUpdatedAt: null, fetchedAt: new Date().toISOString(), routeConfidence: 'schedule', missingFields: [],
                warnings: [
                    ...(isOlderCompletedRecord ? ['Showing the latest available completed flight for this flight number.'] : []),
                    ...(departure.usedStandingData || arrival.usedStandingData ? ['Airport locations come from reference data. Trip details come from AviationStack.'] : []),
                ],
            },
        }, historicalFallback: selection.historicalFallback,
        icao24: typeof flight.aircraft?.icao24 === 'string' && /^[0-9A-F]{6}$/i.test(flight.aircraft.icao24) ? flight.aircraft.icao24.toLowerCase() : null,
        routeCodes: typeof flight.departure?.icao === 'string' && typeof flight.arrival?.icao === 'string'
            && /^[A-Z]{4}$/i.test(flight.departure.icao) && /^[A-Z]{4}$/i.test(flight.arrival.icao)
            ? [flight.departure.icao.toUpperCase(), flight.arrival.icao.toUpperCase()] : null,
        };
    } catch { return null; }
}

function scheduleStatus(flight: AviationStackFlight): FlightStatus['status'] {
    const delayed = [flight.departure?.delay, flight.arrival?.delay].some(value => Number(value) > 0);
    if (delayed && (flight.flight_status === 'scheduled' || flight.flight_status === 'active')) return 'Delayed';
    return ({ scheduled: 'Scheduled', active: 'Active', landed: 'Landed', cancelled: 'Cancelled', diverted: 'Unknown' } as Record<string, FlightStatus['status']>)[flight.flight_status ?? ''] ?? 'Unknown';
}

type Observation = { aircraft: AdsbAircraft; snapshotTime: number; provider: string; matchedBy: 'callsign' | 'aircraft' | 'route' };
type RouteEnds = { departure: FlightStatus['departure']; arrival: FlightStatus['arrival'] };
const FALLBACK_TIMEOUT_MS = 4_000;

/** The ICAO operating callsign written the plain way (BA457 -> BAW457), or null. */
function operatingCallsign(flightNumber: string): string | null {
    const m = flightNumber.match(/^([A-Z]{3}|[A-Z][A-Z0-9]|[0-9][A-Z])(\d{1,4})$/);
    if (!m) return null;
    if (m[1].length === 3) return /^[A-Z]{3}$/.test(m[1]) ? flightNumber : null;
    const icao = CALLSIGN_ALIASES[m[1]];
    return icao && icao.length === 3 ? `${icao}${m[2]}` : null;
}

type FeedQuery = { kind: 'hex'; hex: string } | { kind: 'point'; lat: number; lon: number };
type FeedSnapshot = { now: number; ac: AdsbAircraft[]; provider: string };

/** Aircraft-id or area query: adsb.lol first, adsb.fi when adsb.lol is down or rate-limited. */
async function liveFeed(query: FeedQuery, deadline: number): Promise<FeedSnapshot | null> {
    const feeds: Array<[string, string]> = query.kind === 'hex'
        ? [['adsb.lol', `https://api.adsb.lol/v2/hex/${query.hex}`], ['adsb.fi', `https://opendata.adsb.fi/api/v2/hex/${query.hex}`]]
        : [['adsb.lol', `https://api.adsb.lol/v2/point/${query.lat.toFixed(3)}/${query.lon.toFixed(3)}/250`],
           ['adsb.fi', `https://opendata.adsb.fi/api/v3/lat/${query.lat.toFixed(3)}/lon/${query.lon.toFixed(3)}/dist/250`]];
    for (const [provider, url] of feeds) {
        if ((providerCooldowns.get(provider) ?? 0) > Date.now()) continue;
        if (deadline - Date.now() < 800) break;
        if (provider === 'adsb.fi' && !(await adsbFiSlot(deadline - Date.now() - 800))) continue;
        const timeout = Math.min(FALLBACK_TIMEOUT_MS, deadline - Date.now());
        if (timeout < 500) break;
        try {
            const response = await timedFetch(url, { headers: { Accept: 'application/json' } }, timeout);
            if (response.status === 429) { setCooldown(provider, response.headers.get('retry-after')); continue; }
            if (!response.ok) continue;
            const snapshot = parseAdsbSnapshot(await response.json());
            if (!snapshot) continue;
            // Keep only well-formed rows so a null or partial entry cannot crash a fallback.
            return { provider, now: snapshot.now, ac: snapshot.ac.filter(row => !!row && typeof row === 'object' && typeof row.hex === 'string' && /^[a-f0-9]{6}$/i.test(row.hex)) };
        } catch { /* try the next feed */ }
    }
    return null;
}

/** A plain numeric callsign (BAW455) names its own flight; if it is not this one, the plane is on another leg. */
function namesOtherFlight(flightNumber: string, callsign: string): boolean {
    return /^[A-Z]{3}\d{1,4}$/.test(callsign) && !callsignMatches(flightNumber, callsign);
}

/** Airborne before this flight's departure time means the plane is still on its previous leg. */
function airborneTooEarly(position: PositionSnapshot, route: RouteEnds, nowMs = Date.now()): boolean {
    if (position.onGround !== false || route.departure.actualTime) return false;
    const dep = Date.parse(route.departure.estimatedTime ?? route.departure.scheduledTime ?? '');
    return Number.isFinite(dep) && nowMs < dep - 10 * 60_000;
}

function fresh(row: AdsbAircraft, snapshotTime: number): PositionSnapshot | null {
    try { return normalizeAircraft(row, snapshotTime); } catch { return null; }
}

/** Inside the trip window: from 90 minutes before departure to 90 minutes after arrival. */
function inTripWindow(route: RouteEnds, nowMs = Date.now()): boolean {
    const dep = Date.parse(route.departure.actualTime ?? route.departure.estimatedTime ?? route.departure.scheduledTime ?? '');
    const arr = Date.parse(route.arrival.actualTime ?? route.arrival.estimatedTime ?? route.arrival.scheduledTime ?? '');
    if (!Number.isFinite(dep) || !Number.isFinite(arr)) return false;
    return nowMs >= dep - 90 * 60_000 && nowMs <= arr + 90 * 60_000;
}

/**
 * Failover 1: the schedule names the aircraft (icao24 Mode-S id). Many airlines fly under
 * a radio callsign unlike the flight number (BA457 can be BAW46EZ), so the plain callsign
 * search misses them. The aircraft must sit on this route to be accepted, since the same
 * airframe flies other legs the same day.
 */
async function findByAircraftId(flightNumber: string, hex: string, route: RouteEnds, deadline: number): Promise<Observation | null> {
    if (!/^[a-f0-9]{6}$/.test(hex)) return null;
    const snapshot = await liveFeed({ kind: 'hex', hex }, deadline);
    const row = snapshot?.ac.find(a => String(a.hex).toLowerCase() === hex);
    if (!snapshot || !row) return null;
    const position = fresh(row, snapshot.now);
    return position && !namesOtherFlight(flightNumber, position.callsign) && !airborneTooEarly(position, route)
        && positionFitsRoute(position, route.departure, route.arrival)
        ? { aircraft: row, snapshotTime: snapshot.now, provider: snapshot.provider, matchedBy: 'aircraft' } : null;
}

/**
 * Failover 2: search the sky at the flight's expected position for this airline's aircraft.
 * Needs schedule times: a candidate must be about as far along the route as the clock says,
 * which separates two same-airline flights on one route. The schedule's tail number decides
 * when present; otherwise the candidate's callsign must fly this exact airport pair in the
 * pinned CC0 route data. Only a single match is accepted, never a guess between several.
 */
async function findAlongRoute(flightNumber: string, route: RouteEnds, codes: [string, string], registration: string | null, deadline: number): Promise<Observation | null> {
    const callsign = operatingCallsign(flightNumber);
    const { latitude: a, longitude: b } = route.departure;
    const { latitude: c, longitude: d } = route.arrival;
    const dep = Date.parse(route.departure.actualTime ?? route.departure.estimatedTime ?? route.departure.scheduledTime ?? '');
    const arr = Date.parse(route.arrival.estimatedTime ?? route.arrival.scheduledTime ?? '');
    if (!callsign || a == null || b == null || c == null || d == null || !Number.isFinite(dep) || !Number.isFinite(arr) || arr <= dep) return null;
    const expected = (Date.now() - dep) / (arr - dep);
    if (expected < 0 || expected > 1.1) return null;
    const point = interpolatePosition(a, b, c, d, Math.max(0.05, Math.min(0.95, expected)));
    const snapshot = await liveFeed({ kind: 'point', lat: point.lat, lon: point.lng }, deadline);
    if (!snapshot) return null;
    const airline = callsign.slice(0, 3);
    const tail = registration?.replace(/-/g, '').toUpperCase() ?? null;
    const candidates: Array<{ row: AdsbAircraft; callsign: string; tailMatch: boolean }> = [];
    for (const row of snapshot.ac) {
        const cs = typeof row.flight === 'string' ? row.flight.trim().toUpperCase() : '';
        if (!cs.startsWith(airline) || namesOtherFlight(flightNumber, cs)) continue;
        const position = fresh(row, snapshot.now);
        if (!position || airborneTooEarly(position, route) || position.onGround !== false || !positionFitsRoute(position, route.departure, route.arrival)) continue;
        const progress = progressFromPosition(position, route.departure, route.arrival);
        if (progress === null || Math.abs(progress / 100 - expected) > 0.2) continue;
        const rowTail = typeof row.r === 'string' ? row.r.replace(/-/g, '').toUpperCase() : null;
        if (tail && rowTail && rowTail !== tail) continue; // a different known airframe is not this flight
        candidates.push({ row, callsign: cs, tailMatch: !!tail && rowTail === tail });
    }
    const byTail = candidates.filter(x => x.tailMatch);
    if (byTail.length === 1) return { aircraft: byTail[0].row, snapshotTime: snapshot.now, provider: snapshot.provider, matchedBy: 'aircraft' };
    if (!candidates.length || candidates.length > 6) return null;
    const confirmMs = Math.min(3_000, deadline - Date.now());
    if (confirmMs < 300) return null;
    const signal = AbortSignal.timeout(confirmMs);
    const confirmed = [];
    for (const candidate of candidates) {
        const candidateCodes = await getCallsignRouteCodes(candidate.callsign, signal).catch(() => null);
        if (candidateCodes && candidateCodes[0] === codes[0] && candidateCodes[1] === codes[1]) confirmed.push(candidate);
    }
    return confirmed.length === 1
        ? { aircraft: confirmed[0].row, snapshotTime: snapshot.now, provider: snapshot.provider, matchedBy: 'route' } : null;
}

async function lookup(flightNumber: string): Promise<FlightStatus> {
    const started = Date.now();
    // Failovers run only with enough budget left to finish inside the browser's 18 second timeout.
    const hasBudget = () => Date.now() - started < 8_500;
    // Hard stop for every fallback request, leaving margin under the browser's 18 second timeout.
    const deadline = started + 14_000;
    const schedulePromise = getSchedule(flightNumber);
    const plainCallsign = operatingCallsign(flightNumber);
    const referencePromise = plainCallsign ? getReferenceRouteForFlight(plainCallsign).catch(() => null) : Promise.resolve(null);
    const flight = emptyFlight(flightNumber);
    let observation: Observation | null = null;
    let positionError: unknown = null;
    try { observation = { ...(await getPosition(flightNumber)), matchedBy: 'callsign' }; } catch (error) { positionError = error; }
    const schedule = await schedulePromise;
    const scheduleIsCurrent = !!schedule && !schedule.historicalFallback && ['Scheduled', 'Active', 'Delayed'].includes(schedule.flight.status ?? '');

    const ambiguous = positionError instanceof FlightLookupError && positionError.message.startsWith('More than one aircraft');
    if (!observation && !ambiguous && scheduleIsCurrent && schedule.flight.departure && schedule.flight.arrival) {
        const route = { departure: schedule.flight.departure, arrival: schedule.flight.arrival };
        if (inTripWindow(route) && hasBudget()) {
            if (schedule.icao24) observation = await findByAircraftId(flightNumber, schedule.icao24, route, deadline);
            if (!observation && schedule.routeCodes && hasBudget()) observation = await findAlongRoute(flightNumber, route, schedule.routeCodes, schedule.flight.aircraft?.registration ?? null, deadline);
        }
    }
    // Without a schedule there is no flight-specific identity evidence, so the usual route is shown without guessing a plane.
    const reference = !schedule ? await referencePromise : null;

    let position: ReturnType<typeof normalizeAircraft> | null = null;
    if (observation) {
        try { position = normalizeAircraft(observation.aircraft, observation.snapshotTime); }
        catch (error) { positionError = error; }
    }
    const ignoreSchedule = !!position && !!schedule && observation?.matchedBy === 'callsign' && (
        schedule.historicalFallback || (position.onGround === false && schedule.flight.status === 'Landed')
    );
    const appliedSchedule = schedule && !ignoreSchedule ? schedule.flight : null;
    if (appliedSchedule) Object.assign(flight, appliedSchedule);
    if (position && observation) {
        withPosition(flight, position);
        flight.dataSources.position = observation.provider;
        if (observation.matchedBy !== 'callsign') {
            flight.dataQuality.warnings.push(observation.matchedBy === 'aircraft'
                ? `Aircraft found by the plane ID or tail number in the schedule. It is flying under radio callsign ${position.callsign || 'unknown'}.`
                : `Aircraft matched by airline and route. It is flying under radio callsign ${position.callsign}.`);
        }
        if (position.onGround === false && flight.status === 'Scheduled') flight.status = 'Active';
    } else if (!appliedSchedule && !(reference && !position)) {
        if (positionError instanceof FlightLookupError) throw positionError;
        if (observation) throw new FlightLookupError('NOT_OBSERVED', 'No recent aircraft position was found.');
        throw new FlightLookupError('PROVIDERS_UNAVAILABLE', 'Flight data is temporarily unavailable.');
    }
    if (!appliedSchedule && position && observation?.matchedBy === 'callsign') {
        const airline = airlineFromCallsign(position.callsign);
        if (airline) {
            flight.airline = airline;
            flight.dataQuality.warnings.push('The airline name comes from the aircraft flight code.');
        }
        try {
            const ref = await Promise.race([
                getReferenceRoute(position.callsign, position.lat, position.lon),
                new Promise<null>(resolve => setTimeout(() => resolve(null), 2_500)),
            ]);
            if (ref) {
                Object.assign(flight.departure, ref.departure);
                Object.assign(flight.arrival, ref.arrival);
                flight.dataSources.route = 'Virtual Radar Server (CC0 reference)';
                flight.dataQuality.routeConfidence = 'callsign';
                flight.dataQuality.warnings.push('Route is a callsign reference and may not be this flight’s current route.');
            }
        } catch { /* Reference data is optional; retain the validated live position. */ }
    }
    if (!appliedSchedule && reference && !position && !flight.dataSources.route) {
        Object.assign(flight.departure, reference.departure);
        Object.assign(flight.arrival, reference.arrival);
        flight.dataSources.route = 'Virtual Radar Server (CC0 reference)';
        flight.dataQuality.routeConfidence = 'callsign';
        flight.airline ??= airlineFromCallsign(plainCallsign ?? '');
        flight.dataQuality.warnings.push('Route comes from reference data for this flight number. It is the usual route, not a confirmed trip for today.');
    }
    if (appliedSchedule) {
        flight.dataSources.route = 'aviationstack';
        flight.dataQuality.routeConfidence = 'schedule';
    } else if (!flight.dataSources.route) {
        flight.dataQuality.warnings.push('No verified current schedule is available; schedule times, gate, terminal, and route may be missing.');
    }
    if (position && position.onGround === false) {
        flight.liveData.progress ??= progressFromPosition(position, flight.departure, flight.arrival);
        if (flight.liveData.remainingTime === null) {
            flight.liveData.remainingTime = remainingTimeFromSpeed(position, flight.arrival);
            if (flight.liveData.remainingTime) flight.dataQuality.warnings.push('Time remaining is estimated from the live position and ground speed.');
        }
    }
    const departedAt = Date.parse(flight.departure.actualTime ?? flight.departure.estimatedTime ?? flight.departure.scheduledTime ?? '');
    if (flight.liveData.remainingTime === null && position?.onGround !== true && (flight.status === 'Active' || flight.status === 'Delayed')
        && Number.isFinite(departedAt) && departedAt <= Date.now()) {
        flight.liveData.remainingTime = remainingTimeFromEstimate(flight.arrival.scheduledTime, flight.status);
        if (flight.liveData.remainingTime) flight.dataQuality.warnings.push('Time remaining is based on the scheduled arrival.');
    }
    if (!position && (appliedSchedule || reference)) flight.dataQuality.warnings.push('No recent aircraft position is available for this flight.');
    flight.dataQuality.missingFields = missingFlightFields(flight);
    return flight;
}

export async function getFlightDataServer(value: string): Promise<FlightStatus> {
    const flightNumber = normalizeFlightNumber(value);
    const cached = cache.get(flightNumber);
    if (cached && cached.expiresAt > Date.now()) return structuredClone(cached.value);
    if (cached) cache.delete(flightNumber);
    const existing = inflight.get(flightNumber);
    if (existing) return structuredClone(await existing);
    const negative = negativeCache.get(flightNumber);
    if (negative && negative.expiresAt > Date.now()) throw new FlightLookupError(negative.error.code, negative.error.message);
    if (negative) negativeCache.delete(flightNumber);
    if (inflight.size >= MAX_INFLIGHT_LOOKUPS) throw new FlightLookupError('PROVIDERS_UNAVAILABLE', 'Flight service is busy. Please try again shortly.');
    const request = lookup(flightNumber);
    inflight.set(flightNumber, request);
    try {
        const result = await request;
        if (cache.size >= MAX_CACHE_ENTRIES) cache.delete(cache.keys().next().value as string);
        cache.set(flightNumber, { value: result, expiresAt: Date.now() + CACHE_TTL_MS });
        negativeCache.delete(flightNumber);
        return structuredClone(result);
    } catch (error) {
        if (error instanceof FlightLookupError && error.code === 'NOT_OBSERVED') {
            if (negativeCache.size >= MAX_NEGATIVE_CACHE_ENTRIES) negativeCache.delete(negativeCache.keys().next().value as string);
            negativeCache.set(flightNumber, { error, expiresAt: Date.now() + NEGATIVE_CACHE_TTL_MS });
        }
        throw error;
    } finally { inflight.delete(flightNumber); }
}

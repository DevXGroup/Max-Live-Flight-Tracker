import { FlightLookupError, type FlightAirport, type FlightStatus } from './flight-types';

export const ICAO_TO_IATA: Record<string, string> = {
    AAL:'AA', ACA:'AC', AFR:'AF', AIC:'AI', AMX:'AM', ASA:'AS', FIN:'AY', ITY:'AZ', BAW:'BA', JBU:'B6', EVA:'BR', CCA:'CA', CAL:'CI', CPA:'CX', CSN:'CZ', DAL:'DL', UAE:'EK', ETD:'EY', FFT:'F9', IBE:'IB', JAL:'JL', KAL:'KE', KLM:'KL', DLH:'LH', SWR:'LX', CES:'MU', ANA:'NH', NKS:'NK', ANZ:'NZ', AUA:'OS', AAR:'OZ', QFA:'QF', QTR:'QR', SAS:'SK', SIA:'SQ', AFL:'SU', THY:'TK', UAL:'UA', VIR:'VS', SWA:'WN', WJA:'WS', UPS:'5X', FDX:'FX', RYR:'FR', EZY:'U2', WZZ:'W6', TAP:'TP', SWG:'ZK', VOI:'VY', RPA:'YX', ENY:'MQ', SKW:'OO', JZA:'QK', AJM:'GP',
};
export const CALLSIGN_ALIASES: Record<string, string> = Object.fromEntries(
    Object.entries(ICAO_TO_IATA).flatMap(([icao, iata]) => [[icao, iata], [iata, icao]]),
);

export function normalizeFlightNumber(input: string): string {
    const value = input.trim().toUpperCase().replace(/\s+/g, '');
    const marketingNumber = /^([A-Z]{3}|[A-Z][A-Z0-9]|[0-9][A-Z])\d{1,4}[A-Z]?$/.test(value);
    const operationalCallsign = value.length <= 8 && /^[A-Z]{2,4}\d{1,4}[A-Z]{1,2}$/.test(value);
    if (value.length > 12 || (!marketingNumber && !operationalCallsign)) {
        throw new FlightLookupError('INVALID_FLIGHT', 'Enter a valid flight number, such as WN1781.');
    }
    return value;
}

export function callsignMatches(input: string, callsign: unknown): boolean {
    if (typeof callsign !== 'string') return false;
    const observed = callsign.trim().toUpperCase().replace(/\s+/g, '');
    const requested = input.toUpperCase();
    if (observed === requested) return true;
    const parsed = requested.match(/^([A-Z]{3}|[A-Z][A-Z0-9]|[0-9][A-Z])(\d{1,4}[A-Z]?)$/);
    if (!parsed) return false;
    const alias = CALLSIGN_ALIASES[parsed[1]];
    return !!alias && observed === `${alias}${parsed[2]}`;
}

export interface AdsbAircraft {
    hex?: unknown; flight?: unknown; seen_pos?: unknown; lat?: unknown; lon?: unknown;
    alt_baro?: unknown; gs?: unknown; track?: unknown; r?: unknown; t?: unknown;
}

export interface AdsbSnapshot { now: number; ac: AdsbAircraft[] }
export interface SelectedAircraft { aircraft: AdsbAircraft; snapshotTime: number }

function finiteNumber(v: unknown): number | null {
    return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

export function parseAdsbSnapshot(value: unknown): AdsbSnapshot | null {
    if (!value || typeof value !== 'object' || !('ac' in value) || !Array.isArray(value.ac) || !('now' in value)) return null;
    const now = finiteNumber(value.now);
    if (now === null || now < 1_000_000_000_000) return null;
    return { now, ac: value.ac as AdsbAircraft[] };
}

export function selectAircraft(input: string, snapshot: AdsbSnapshot, wallNowMs = Date.now()): SelectedAircraft | null {
    const snapshotAge = wallNowMs - snapshot.now;
    if (snapshotAge < -5_000 || snapshotAge > 120_000) return null;
    const fresh = snapshot.ac.filter((row) => {
        if (!row || typeof row !== 'object') return false;
        if (!callsignMatches(input, row.flight)) return false;
        const age = finiteNumber(row.seen_pos);
        const lat = finiteNumber(row.lat), lon = finiteNumber(row.lon);
        return age !== null && age >= 0 && age + Math.max(0, snapshotAge) / 1000 <= 120
            && lat !== null && lat >= -90 && lat <= 90
            && lon !== null && lon >= -180 && lon <= 180
            && typeof row.hex === 'string' && /^[a-f0-9]{6}$/i.test(row.hex);
    });
    const byHex = new Map(fresh.map((row) => [String(row.hex).toLowerCase(), row]));
    if (byHex.size > 1) throw new FlightLookupError('NOT_OBSERVED', 'More than one aircraft matched this callsign. Try again later.');
    const row = byHex.values().next().value as AdsbAircraft | undefined;
    return row ? { aircraft: row, snapshotTime: snapshot.now } : null;
}

const emptyAirport = (): FlightAirport => ({ airport: null, code: null, terminal: null, gate: null, scheduledTime: null, estimatedTime: null, actualTime: null, timezone: null, latitude: null, longitude: null });
const validNumber = (v: unknown, min: number, max: number): number | null => {
    const n = finiteNumber(v);
    return n !== null && n >= min && n <= max ? n : null;
};

export interface PositionSnapshot { lat: number; lon: number; altitude: number | null; speed: number | null; heading: number | null; registration: string | null; model: string | null; updatedAt: string; hex: string; callsign: string; onGround: boolean | null }

export function normalizeAircraft(row: AdsbAircraft, snapshotTimeMs: number, wallNowMs = Date.now()): PositionSnapshot {
    const lat = validNumber(row.lat, -90, 90), lon = validNumber(row.lon, -180, 180);
    if (lat === null || lon === null) throw new FlightLookupError('NOT_OBSERVED', 'No recent aircraft position was found.');
    const seen = validNumber(row.seen_pos, 0, 120);
    if (seen === null || snapshotTimeMs < 1_000_000_000_000 || wallNowMs - snapshotTimeMs > 120_000 || snapshotTimeMs - wallNowMs > 5_000 || seen + Math.max(0, wallNowMs - snapshotTimeMs) / 1000 > 120) {
        throw new FlightLookupError('NOT_OBSERVED', 'No recent aircraft position was found.');
    }
    const alt = row.alt_baro === 'ground' ? null : validNumber(row.alt_baro, 0, 60000);
    return {
        lat, lon, altitude: alt,
        speed: validNumber(row.gs, 0, 800), heading: validNumber(row.track, 0, 360), // track over ground, shown as heading in the UI
        registration: typeof row.r === 'string' && row.r.trim() ? row.r.trim() : null,
        model: typeof row.t === 'string' && row.t.trim() ? row.t.trim() : null,
        updatedAt: new Date(snapshotTimeMs - seen * 1000).toISOString(), hex: String(row.hex).toUpperCase(), callsign: String(row.flight ?? '').trim().toUpperCase(),
        onGround: row.alt_baro === 'ground' ? true : validNumber(row.alt_baro, 0, 60000) !== null ? false : null,
    };
}

export function emptyFlight(input: string, now = new Date()): FlightStatus {
    return {
        flightNumber: input, flightDate: null, airline: null, status: 'Unknown',
        departure: emptyAirport(), arrival: emptyAirport(),
        aircraft: { model: null, registration: null, speed: null, altitude: null, heading: null },
        liveData: { latitude: null, longitude: null, progress: null, remainingTime: null },
        dataSources: { position: null, route: null, schedule: null },
        dataQuality: { positionUpdatedAt: null, fetchedAt: now.toISOString(), routeConfidence: 'unknown', missingFields: [], warnings: [], },
    };
}

export function missingFlightFields(flight: FlightStatus): string[] {
    const missing: string[] = [];
    const fields: Array<[string, unknown]> = [
        ['airline', flight.airline], ['flightDate', flight.flightDate],
        ['departure.airport', flight.departure.airport], ['departure.code', flight.departure.code],
        ['departure.terminal', flight.departure.terminal], ['departure.gate', flight.departure.gate],
        ['departure.scheduledTime', flight.departure.scheduledTime], ['departure.estimatedTime', flight.departure.estimatedTime], ['departure.actualTime', flight.departure.actualTime],
        ['departure.timezone', flight.departure.timezone], ['departure.latitude', flight.departure.latitude], ['departure.longitude', flight.departure.longitude],
        ['arrival.airport', flight.arrival.airport], ['arrival.code', flight.arrival.code],
        ['arrival.terminal', flight.arrival.terminal], ['arrival.gate', flight.arrival.gate],
        ['arrival.scheduledTime', flight.arrival.scheduledTime], ['arrival.estimatedTime', flight.arrival.estimatedTime], ['arrival.actualTime', flight.arrival.actualTime],
        ['arrival.timezone', flight.arrival.timezone], ['arrival.latitude', flight.arrival.latitude], ['arrival.longitude', flight.arrival.longitude],
        ['aircraft.model', flight.aircraft.model], ['aircraft.registration', flight.aircraft.registration],
        ['aircraft.speed', flight.aircraft.speed], ['aircraft.altitude', flight.aircraft.altitude], ['aircraft.heading', flight.aircraft.heading],
        ['liveData.latitude', flight.liveData.latitude], ['liveData.longitude', flight.liveData.longitude],
        ['liveData.progress', flight.liveData.progress], ['liveData.remainingTime', flight.liveData.remainingTime],
    ];
    for (const [name, value] of fields) if (value === null) missing.push(name);
    return missing;
}

/**
 * AviationStack writes airport-local wall-clock times with a literal "+00:00" offset
 * (live check 2026-12-15: BA457 "departed MAD 11:03+00:00, landed LHR 11:53+00:00",
 * a 50 minute flight if read as UTC; UA1759 KOA 20:25 is the local evening departure).
 * Reinterpret that exact form in the airport's IANA zone. A real "Z" or non-zero offset
 * is trusted as written.
 */
export function providerLocalTimeToUtc(value: unknown, timezone: unknown): string | null {
    if (typeof value !== 'string') return null;
    const wall = value.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?\+00:?00$/);
    if (wall && (typeof timezone !== 'string' || !timezone)) return null; // local time with no zone cannot be placed
    if (!wall) {
        if (!/(Z|[+-]\d{2}:?\d{2})$/i.test(value)) return null;
        const date = new Date(value);
        return Number.isFinite(date.getTime()) ? date.toISOString() : null;
    }
    const [, y, mo, d, h, mi, s] = wall;
    if (+mo < 1 || +mo > 12 || +d < 1 || +d > 31 || +h > 23 || +mi > 59 || +(s ?? 0) > 59) return null;
    const asUtc = Date.UTC(+y, +mo - 1, +d, +h, +mi, +(s ?? 0));
    if (!Number.isFinite(asUtc) || new Date(asUtc).getUTCDate() !== +d) return null;
    try {
        // Two passes settle the offset across a DST boundary.
        let guess = asUtc;
        for (let i = 0; i < 2; i++) guess = asUtc - zoneOffsetMs(guess, timezone as string);
        // Round trip: a wall time skipped by a DST jump does not exist, so it is unavailable.
        if (guess + zoneOffsetMs(guess, timezone as string) !== asUtc) return null;
        return new Date(guess).toISOString();
    } catch { return null; }
}

function zoneOffsetMs(instantMs: number, timezone: string): number {
    const parts = new Intl.DateTimeFormat('en-US', {
        timeZone: timezone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
    }).formatToParts(new Date(instantMs));
    const f = Object.fromEntries(parts.map(p => [p.type, p.value]));
    const local = Date.UTC(+f.year, +f.month - 1, +f.day, +f.hour, +f.minute, +f.second);
    return local - Math.floor(instantMs / 1000) * 1000;
}

type Point = { latitude: number | null; longitude: number | null };
const toRad = (d: number) => d * Math.PI / 180;
export function distanceKm(aLat: number, aLon: number, bLat: number, bLon: number): number {
    const dLat = toRad(bLat - aLat), dLon = toRad(bLon - aLon);
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(aLat)) * Math.cos(toRad(bLat)) * Math.sin(dLon / 2) ** 2;
    return 6371 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}
function bearingDeg(aLat: number, aLon: number, bLat: number, bLon: number): number {
    const dLon = toRad(bLon - aLon);
    const y = Math.sin(dLon) * Math.cos(toRad(bLat));
    const x = Math.cos(toRad(aLat)) * Math.sin(toRad(bLat)) - Math.sin(toRad(aLat)) * Math.cos(toRad(bLat)) * Math.cos(dLon);
    return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
}

/**
 * True when an observed aircraft is plausibly flying this route right now: airborne inside
 * the route corridor and tracking toward the arrival airport, or on the ground at one of
 * the two airports. Used to accept a position found by aircraft id or area search, where
 * the callsign does not prove the flight.
 */
export function positionFitsRoute(position: PositionSnapshot, departure: Point, arrival: Point): boolean {
    const { latitude: a, longitude: b } = departure;
    const { latitude: c, longitude: d } = arrival;
    if (a == null || b == null || c == null || d == null) return false;
    const direct = distanceKm(a, b, c, d);
    if (direct < 20) return false;
    const toDep = distanceKm(position.lat, position.lon, a, b);
    const toArr = distanceKm(position.lat, position.lon, c, d);
    if (position.onGround === true) return toDep <= 8 || toArr <= 8;
    if (toDep + toArr > direct + Math.max(100, direct * 0.15)) return false;
    // Just after takeoff the track can point anywhere; otherwise it must head for the arrival airport.
    if (position.heading === null || toDep < 40) return true;
    const diff = Math.abs(((position.heading - bearingDeg(position.lat, position.lon, c, d)) + 540) % 360 - 180);
    return diff <= (toArr < 60 ? 100 : 60);
}

/** Percent of the route flown, from a live position and both airport endpoints. */
export function progressFromPosition(position: { lat: number; lon: number }, departure: Point, arrival: Point): number | null {
    const { latitude: a, longitude: b } = departure;
    const { latitude: c, longitude: d } = arrival;
    if (a == null || b == null || c == null || d == null) return null;
    const flown = distanceKm(a, b, position.lat, position.lon);
    const left = distanceKm(position.lat, position.lon, c, d);
    if (flown + left <= 0) return null;
    return Math.round(Math.max(0, Math.min(100, flown / (flown + left) * 100)) * 10) / 10;
}

/** Time left at the current ground speed. Null below cruise-like speed (taxi, climb-out, holding) or without the airport. */
export function remainingTimeFromSpeed(position: { lat: number; lon: number; speed: number | null }, arrival: Point): string | null {
    if (arrival.latitude == null || arrival.longitude == null || position.speed === null || position.speed < 250) return null;
    const km = distanceKm(position.lat, position.lon, arrival.latitude, arrival.longitude);
    return formatMinutes(Math.round(km / (position.speed * 1.852) * 60));
}

function formatMinutes(totalMinutes: number): string {
    const hours = Math.floor(totalMinutes / 60);
    const minutes = totalMinutes % 60;
    return hours > 0 ? `${hours}h ${minutes}m` : `${minutes}m`;
}

export function remainingTimeFromEstimate(estimatedArrival: string | null, status: FlightStatus['status'], nowMs = Date.now()): string | null {
    if (!estimatedArrival || (status !== 'Active' && status !== 'Delayed')) return null;
    const arrivalMs = Date.parse(estimatedArrival);
    if (!Number.isFinite(arrivalMs) || arrivalMs <= nowMs) return null;
    return formatMinutes(Math.floor((arrivalMs - nowMs) / 60_000));
}

export function withPosition(flight: FlightStatus, position: PositionSnapshot): FlightStatus {
    flight.liveData.latitude = position.lat;
    flight.liveData.longitude = position.lon;
    flight.aircraft.speed = position.speed;
    flight.aircraft.altitude = position.altitude;
    flight.aircraft.heading = position.heading;
    if (position.registration !== null) flight.aircraft.registration = position.registration;
    if (position.model !== null) flight.aircraft.model = position.model;
    if (flight.status === 'Unknown' && position.onGround !== null) flight.status = position.onGround ? 'On Ground' : 'Active';
    flight.dataSources.position = 'adsb.lol';
    flight.dataQuality.positionUpdatedAt = position.updatedAt;
    flight.dataQuality.warnings.push('Position comes from shared aircraft tracking stations.');
    flight.dataQuality.missingFields = missingFlightFields(flight);
    return flight;
}

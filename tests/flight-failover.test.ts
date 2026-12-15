import assert from 'node:assert/strict';
import test from 'node:test';
import Module from 'node:module';
import { positionFitsRoute, providerLocalTimeToUtc, type PositionSnapshot } from '../src/lib/flight-normalize';

type ModuleLoader = (this: unknown, request: string, parent: unknown, isMain: boolean) => unknown;
const mutableModule = Module as unknown as { _load: ModuleLoader };
const originalLoad = mutableModule._load;
mutableModule._load = function(request: string, parent: unknown, isMain: boolean) {
    if (request === 'server-only') return {};
    return originalLoad.call(this, request, parent, isMain);
};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { getFlightDataServer } = require('../src/lib/flight-server') as typeof import('../src/lib/flight-server');
mutableModule._load = originalLoad;

const MAD = { latitude: 40.4719, longitude: -3.5626 };
const LHR = { latitude: 51.4706, longitude: -0.4619 };
const ROUTES_CSV = 'Callsign,Code,Number,AirlineCode,AirportCodes\nBAW457,BAW,457,BAW,LEMD-EGLL\nBAW481,BAW,481,BAW,LEMD-EGLL\nBAW46EZ,BAW,46EZ,BAW,LEMD-EGLL\nBAW45EM,BAW,45EM,BAW,LEMD-EGLL\nBAW422,BAW,422,BAW,EGLL-LEMD\nBAW465,BAW,465,BAW,LEMD-EGLL\n';
const LE_CSV = 'Code,Name,ICAO,IATA,Location,CountryISO2,Latitude,Longitude,AltitudeFeet\nLEMD,Madrid Barajas,LEMD,MAD,Madrid,ES,40.4719,-3.5626,2000\n';
const EG_CSV = 'Code,Name,ICAO,IATA,Location,CountryISO2,Latitude,Longitude,AltitudeFeet\nEGLL,London Heathrow,EGLL,LHR,London,GB,51.4706,-0.4619,83\n';

function json(body: unknown, status = 200) { return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }); }
function setEnv(key: string, value: string | undefined) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
/** AviationStack style: airport-local wall clock with a literal +00:00 offset. */
function wall(ms: number, zone: string) {
    const f = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
        .formatToParts(new Date(ms)).map(p => [p.type, p.value]));
    return `${f.year}-${f.month}-${f.day}T${f.hour}:${f.minute}:00+00:00`;
}
function localDate(ms: number, zone: string) {
    return new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms));
}
function referenceCsv(url: string): Response | null {
    if (!url.includes('raw.githubusercontent.com/vradarserver')) return null;
    if (url.endsWith('/routes/schema-01/B/BAW-all.csv')) return new Response(ROUTES_CSV);
    if (url.endsWith('/airports/schema-01/L/LE.csv')) return new Response(LE_CSV);
    if (url.endsWith('/airports/schema-01/E/EG.csv')) return new Response(EG_CSV);
    return new Response('', { status: 404 });
}
function schedule(flightIata: string, depMs: number, arrMs: number, icao24: string | null) {
    return { data: [{
        flight_date: localDate(depMs, 'Europe/Madrid'), flight_status: 'active',
        flight: { iata: flightIata, icao: `BAW${flightIata.slice(2)}` }, airline: { name: 'British Airways' },
        departure: { airport: 'Barajas', iata: 'MAD', icao: 'LEMD', timezone: 'Europe/Madrid', terminal: '4S', scheduled: wall(depMs, 'Europe/Madrid'), actual: wall(depMs, 'Europe/Madrid') },
        arrival: { airport: 'Heathrow', iata: 'LHR', icao: 'EGLL', timezone: 'Europe/London', terminal: '5', scheduled: wall(arrMs, 'Europe/London') },
        aircraft: { registration: null, iata: null, icao: null, icao24 },
    }] };
}
const onRoute = (now: number, hex: string, flight: string) => ({ hex, flight: `${flight}  `, seen_pos: 2, lat: 47.07, lon: -1.70, alt_baro: 37000, gs: 450, track: 15, r: 'G-NEOV', t: 'A21N', _now: now });

test('AviationStack local wall times become true UTC in the airport zone', () => {
    assert.equal(providerLocalTimeToUtc('2026-12-15T10:30:00+00:00', 'Europe/Madrid'), '2026-12-15T09:30:00.000Z');
    assert.equal(providerLocalTimeToUtc('2026-12-14T20:25:00+00:00', 'Pacific/Honolulu'), '2026-12-15T06:25:00.000Z');
    assert.equal(providerLocalTimeToUtc('2026-07-04T09:00:00+00:00', 'America/New_York'), '2026-07-04T13:00:00.000Z');
    assert.equal(providerLocalTimeToUtc('2026-12-15T11:55:00+00:00', 'Europe/London'), '2026-12-15T11:55:00.000Z');
    // A real UTC "Z" or a non-zero offset is trusted as written.
    assert.equal(providerLocalTimeToUtc('2026-12-15T10:30:00Z', 'Europe/Madrid'), '2026-12-15T10:30:00.000Z');
    assert.equal(providerLocalTimeToUtc('2026-12-15T10:30:00+01:00', 'Europe/Madrid'), '2026-12-15T09:30:00.000Z');
    assert.equal(providerLocalTimeToUtc('2026-12-15T10:30:00', 'Europe/Madrid'), null);
});

test('route fit accepts an on-route aircraft heading to arrival and rejects the return leg or a detour', () => {
    const base: PositionSnapshot = { lat: 47.07, lon: -1.7, altitude: 37000, speed: 450, heading: 15, registration: null, model: null, updatedAt: '', hex: 'ABC123', callsign: 'BAW46EZ', onGround: false };
    assert.equal(positionFitsRoute(base, MAD, LHR), true);
    assert.equal(positionFitsRoute({ ...base, heading: 195 }, MAD, LHR), false, 'flying the opposite leg');
    assert.equal(positionFitsRoute({ ...base, lat: 45, lon: 10 }, MAD, LHR), false, 'far off the route');
    assert.equal(positionFitsRoute({ ...base, onGround: true, lat: 40.47, lon: -3.56 }, MAD, LHR), true, 'at the gate in Madrid');
    assert.equal(positionFitsRoute({ ...base, onGround: true }, MAD, LHR), false, 'on the ground mid-route');
});

test('BA flight flying under a different callsign is found by the schedule aircraft id', async () => {
    setEnv('DATA_SOURCE', 'hybrid'); setEnv('AVIATION_STACK_KEY', 'test-only-placeholder'); setEnv('FLIGHT_POSITION_PROVIDERS', undefined);
    const now = Date.now();
    const urls: string[] = [];
    const before = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input); urls.push(url);
        if (url.includes('aviationstack.com')) return json(schedule('BA457', now - 60 * 60_000, now + 50 * 60_000, '4081BF'));
        if (url.includes('api.adsb.lol/v2/callsign/')) return json({ now, ac: [] });
        if (url.includes('api.adsb.lol/v2/hex/4081bf')) return json({ now, ac: [onRoute(now, '4081bf', 'BAW46EZ')] });
        return referenceCsv(url) ?? new Response('', { status: 404 });
    }) as typeof fetch;
    try {
        const result = await getFlightDataServer('BA457');
        assert.equal(result.liveData.latitude, 47.07);
        assert.equal(result.status, 'Active');
        assert.equal(result.aircraft.registration, 'G-NEOV');
        assert.ok(result.liveData.progress !== null && result.liveData.progress > 40 && result.liveData.progress < 80);
        assert.match(result.liveData.remainingTime ?? '', /m$/);
        assert.ok(result.dataQuality.warnings.some(w => w.includes('BAW46EZ')));
        // Local Madrid departure, not the same digits read as UTC.
        assert.equal(result.departure.actualTime, new Date(Math.floor((now - 60 * 60_000) / 60_000) * 60_000).toISOString());
        assert.equal(urls.some(u => u.includes('/v2/point/')), false, 'no area search once the aircraft id matched');
    } finally { globalThis.fetch = before; }
});

test('aircraft id flying a different leg is rejected and the route search finds the right plane', async () => {
    setEnv('DATA_SOURCE', 'hybrid'); setEnv('AVIATION_STACK_KEY', 'test-only-placeholder'); setEnv('FLIGHT_POSITION_PROVIDERS', undefined);
    const now = Date.now();
    const before = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('aviationstack.com')) return json(schedule('BA459', now - 60 * 60_000, now + 50 * 60_000, '4076E4'));
        if (url.includes('api.adsb.lol/v2/callsign/')) return json({ now, ac: [] });
        if (url.includes('api.adsb.lol/v2/hex/')) return json({ now, ac: [{ ...onRoute(now, '4076e4', 'SHT8R'), lat: 54, lon: -3, track: 330 }] });
        if (url.includes('api.adsb.lol/v2/point/')) return json({ now, ac: [
            onRoute(now, 'aaa111', 'BAW46EZ'),
            { ...onRoute(now, 'bbb222', 'BAW422'), track: 195 },
            { ...onRoute(now, 'ccc333', 'IBE09VP') },
        ] });
        return referenceCsv(url) ?? new Response('', { status: 404 });
    }) as typeof fetch;
    try {
        const result = await getFlightDataServer('BA459');
        assert.equal(result.liveData.latitude, 47.07);
        assert.equal(result.dataSources.position, 'adsb.lol');
        assert.ok(result.dataQuality.warnings.some(w => w.includes('matched by airline and route') && w.includes('BAW46EZ')));
    } finally { globalThis.fetch = before; }
});

test('two confirmed candidates stay unresolved instead of guessing a plane', async () => {
    setEnv('DATA_SOURCE', 'hybrid'); setEnv('AVIATION_STACK_KEY', 'test-only-placeholder'); setEnv('FLIGHT_POSITION_PROVIDERS', undefined);
    const now = Date.now();
    const before = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('aviationstack.com')) return json(schedule('BA461', now - 60 * 60_000, now + 50 * 60_000, null));
        if (url.includes('api.adsb.lol/v2/callsign/')) return json({ now, ac: [] });
        if (url.includes('api.adsb.lol/v2/point/')) return json({ now, ac: [onRoute(now, 'aaa111', 'BAW46EZ'), onRoute(now, 'ddd444', 'BAW45EM')] });
        return referenceCsv(url) ?? new Response('', { status: 404 });
    }) as typeof fetch;
    try {
        const result = await getFlightDataServer('BA461');
        assert.equal(result.liveData.latitude, null);
        assert.equal(result.dataSources.schedule, 'aviationstack');
        assert.equal(result.liveData.remainingTime !== null, true, 'falls back to the scheduled arrival');
        assert.ok(result.dataQuality.warnings.includes('Time remaining is based on the scheduled arrival.'));
    } finally { globalThis.fetch = before; }
});

test('the schedule tail number picks the right plane when two same-airline flights share the route', async () => {
    setEnv('DATA_SOURCE', 'hybrid'); setEnv('AVIATION_STACK_KEY', 'test-only-placeholder'); setEnv('FLIGHT_POSITION_PROVIDERS', undefined);
    const now = Date.now();
    const before = globalThis.fetch;
    const body = schedule('BA467', now - 60 * 60_000, now + 50 * 60_000, null);
    Object.assign(body.data[0].aircraft, { registration: 'G-TTNR' });
    globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('aviationstack.com')) return json(body);
        if (url.includes('api.adsb.lol/v2/callsign/')) return json({ now, ac: [] });
        if (url.includes('api.adsb.lol/v2/point/')) return json({ now, ac: [
            { ...onRoute(now, 'aaa111', 'BAW4MJ'), r: 'G-TNEK' },
            { ...onRoute(now, 'eee555', 'BAW46EZ'), r: 'G-TTNR', lat: 46.5 },
        ] });
        return referenceCsv(url) ?? new Response('', { status: 404 });
    }) as typeof fetch;
    try {
        const result = await getFlightDataServer('BA467');
        assert.equal(result.liveData.latitude, 46.5);
        assert.equal(result.aircraft.registration, 'G-TTNR');
    } finally { globalThis.fetch = before; }
});

test('a delayed flight that has not left yet gets no countdown from the schedule', async () => {
    setEnv('DATA_SOURCE', 'hybrid'); setEnv('AVIATION_STACK_KEY', 'test-only-placeholder'); setEnv('FLIGHT_POSITION_PROVIDERS', undefined);
    const now = Date.now();
    const before = globalThis.fetch;
    const body = schedule('BA471', now + 90 * 60_000, now + 4 * 60 * 60_000, null);
    Object.assign(body.data[0], { flight_status: 'scheduled' });
    Object.assign(body.data[0].departure, { actual: null, delay: 20 });
    globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('aviationstack.com')) return json(body);
        if (url.includes('api.adsb.lol')) return json({ now, ac: [] });
        return referenceCsv(url) ?? new Response('', { status: 404 });
    }) as typeof fetch;
    try {
        const result = await getFlightDataServer('BA471');
        assert.equal(result.status, 'Delayed');
        assert.equal(result.liveData.remainingTime, null);
    } finally { globalThis.fetch = before; }
});

test('with no schedule and no live match, the reference route is still shown instead of an error', async () => {
    setEnv('DATA_SOURCE', undefined); setEnv('AVIATION_STACK_KEY', undefined); setEnv('FLIGHT_POSITION_PROVIDERS', undefined);
    const now = Date.now();
    const before = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('api.adsb.lol')) return json({ now, ac: [] });
        return referenceCsv(url) ?? new Response('', { status: 404 });
    }) as typeof fetch;
    try {
        const result = await getFlightDataServer('BA465');
        assert.equal(result.departure.code, 'MAD');
        assert.equal(result.arrival.code, 'LHR');
        assert.equal(result.airline, 'British Airways');
        assert.equal(result.liveData.latitude, null);
        assert.equal(result.dataQuality.routeConfidence, 'callsign');
        assert.ok(result.dataQuality.warnings.some(w => w.includes('not a confirmed trip for today')));
        await assert.rejects(getFlightDataServer('BA23'), /No recent position/);
    } finally { globalThis.fetch = before; }
});

test('review fixes: impossible or zone-less local times are unavailable', () => {
    assert.equal(providerLocalTimeToUtc('2026-03-08T02:30:00+00:00', 'America/New_York'), null, 'skipped by the DST jump');
    assert.equal(providerLocalTimeToUtc('2026-12-15T12:95:00+00:00', 'Europe/Paris'), null);
    assert.equal(providerLocalTimeToUtc('2026-02-30T10:00:00+00:00', 'Europe/Paris'), null);
    assert.equal(providerLocalTimeToUtc('2026-12-15T13:50:00+00:00', null), null, 'local time without a zone');
    assert.equal(providerLocalTimeToUtc('2026-11-01T01:30:00+00:00', 'America/New_York') !== null, true, 'repeated hour still resolves');
});

test('review fixes: a plane leaving the arrival airport on its next leg is not the inbound flight', () => {
    const leaving: PositionSnapshot = { lat: 51.40, lon: -0.50, altitude: 9000, speed: 280, heading: 195, registration: null, model: null, updatedAt: '', hex: 'ABC123', callsign: 'BAW422', onGround: false };
    assert.equal(positionFitsRoute(leaving, MAD, LHR), false);
    assert.equal(positionFitsRoute({ ...leaving, heading: 40 }, MAD, LHR), true, 'approaching LHR');
});

function fallbackFetch(now: number, body: unknown, adsb: (url: string) => unknown) {
    return (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('aviationstack.com')) return json(body);
        if (url.includes('api.adsb.lol')) return json(adsb(url) ?? { now, ac: [] });
        return referenceCsv(url) ?? new Response('', { status: 404 });
    }) as typeof fetch;
}

test('review fixes: malformed rows, a different known tail, and an ambiguous callsign never yield a guessed plane', async () => {
    setEnv('DATA_SOURCE', 'hybrid'); setEnv('AVIATION_STACK_KEY', 'test-only-placeholder'); setEnv('FLIGHT_POSITION_PROVIDERS', undefined);
    const now = Date.now();
    const before = globalThis.fetch;
    try {
        globalThis.fetch = fallbackFetch(now, schedule('BA473', now - 60 * 60_000, now + 50 * 60_000, '4081BF'),
            url => url.includes('/v2/hex/') || url.includes('/v2/point/') ? { now, ac: [null, { hex: 7 }, 'x'] } : null);
        const malformed = await getFlightDataServer('BA473');
        assert.equal(malformed.liveData.latitude, null);
        assert.equal(malformed.dataSources.schedule, 'aviationstack');

        const withTail = schedule('BA475', now - 60 * 60_000, now + 50 * 60_000, null);
        Object.assign(withTail.data[0].aircraft, { registration: 'G-TTNR' });
        globalThis.fetch = fallbackFetch(now, withTail,
            url => url.includes('/v2/point/') ? { now, ac: [{ ...onRoute(now, 'aaa111', 'BAW46EZ'), r: 'G-NEOV' }] } : null);
        const wrongTail = await getFlightDataServer('BA475');
        assert.equal(wrongTail.liveData.latitude, null, 'BAW46EZ is a different airframe than the scheduled G-TTNR');

        globalThis.fetch = fallbackFetch(now, schedule('BA477', now - 60 * 60_000, now + 50 * 60_000, null), url => {
            if (url.includes('/v2/callsign/')) return { now, ac: [onRoute(now, 'aaa111', 'BAW477'), onRoute(now, 'bbb222', 'BAW477')] };
            if (url.includes('/v2/point/')) return { now, ac: [onRoute(now, 'ccc333', 'BAW46EZ')] };
            return null;
        });
        const ambiguous = await getFlightDataServer('BA477');
        assert.equal(ambiguous.liveData.latitude, null);
    } finally { globalThis.fetch = before; }
});

test('review fixes: a route search only accepts a plane as far along as the clock says', async () => {
    setEnv('DATA_SOURCE', 'hybrid'); setEnv('AVIATION_STACK_KEY', 'test-only-placeholder'); setEnv('FLIGHT_POSITION_PROVIDERS', undefined);
    const now = Date.now();
    const before = globalThis.fetch;
    try {
        // Flight departed 5 minutes ago; the only on-route BA plane is 60% along, an earlier flight.
        globalThis.fetch = fallbackFetch(now, schedule('BA479', now - 5 * 60_000, now + 120 * 60_000, null),
            url => url.includes('/v2/point/') ? { now, ac: [onRoute(now, 'aaa111', 'BAW46EZ')] } : null);
        const result = await getFlightDataServer('BA479');
        assert.equal(result.liveData.latitude, null);
    } finally { globalThis.fetch = before; }
});

test('review fixes: with no schedule, a same-route plane is not claimed and a far-away callsign match keeps no reference route', async () => {
    setEnv('DATA_SOURCE', undefined); setEnv('AVIATION_STACK_KEY', undefined); setEnv('FLIGHT_POSITION_PROVIDERS', undefined);
    const now = Date.now();
    const before = globalThis.fetch;
    try {
        globalThis.fetch = fallbackFetch(now, null, url => url.includes('/v2/point/') ? { now, ac: [onRoute(now, 'aaa111', 'BAW46EZ')] } : null);
        const noSchedule = await getFlightDataServer('BA481');
        assert.equal(noSchedule.liveData.latitude, null);

        globalThis.fetch = fallbackFetch(now, null, url => url.endsWith('/v2/callsign/BAW457')
            ? { now, ac: [{ ...onRoute(now, 'fff666', 'BAW457'), lat: 35.5, lon: 139.8 }] } : null);
        const tokyo = await getFlightDataServer('BAW457');
        assert.equal(tokyo.liveData.latitude, 35.5);
        assert.equal(tokyo.departure.code, null, 'MAD-LHR reference does not fit a plane over Tokyo');
        assert.equal(tokyo.liveData.remainingTime, null);
    } finally { globalThis.fetch = before; }
});

test('gemini review: a plane still on its previous leg or named as another flight is not this flight', async () => {
    setEnv('DATA_SOURCE', 'hybrid'); setEnv('AVIATION_STACK_KEY', 'test-only-placeholder'); setEnv('FLIGHT_POSITION_PROVIDERS', undefined);
    const now = Date.now();
    const before = globalThis.fetch;
    try {
        // Departs in 60 minutes; the scheduled airframe is airborne near Madrid finishing its inbound leg.
        const early = schedule('BA483', now + 60 * 60_000, now + 3 * 60 * 60_000, '4008F2');
        Object.assign(early.data[0], { flight_status: 'scheduled' });
        Object.assign(early.data[0].departure, { actual: null });
        globalThis.fetch = fallbackFetch(now, early, url => url.includes('/v2/hex/')
            ? { now, ac: [{ ...onRoute(now, '4008f2', 'BAW46EZ'), lat: 40.6, lon: -3.5, track: 200 }] } : null);
        const previousLeg = await getFlightDataServer('BA483');
        assert.equal(previousLeg.liveData.latitude, null);
        assert.equal(previousLeg.status, 'Scheduled');

        // In flight, but the only on-route plane broadcasts another plain flight number.
        globalThis.fetch = fallbackFetch(now, schedule('BA485', now - 60 * 60_000, now + 50 * 60_000, '4008F3'), url => {
            if (url.includes('/v2/hex/')) return { now, ac: [onRoute(now, '4008f3', 'BAW1387')] };
            if (url.includes('/v2/point/')) return { now, ac: [onRoute(now, 'aaa111', 'BAW457')] };
            return null;
        });
        const otherFlight = await getFlightDataServer('BA485');
        assert.equal(otherFlight.liveData.latitude, null);
    } finally { globalThis.fetch = before; }
});

test('climb-out speed gives no speed estimate; the scheduled arrival is used instead', async () => {
    setEnv('DATA_SOURCE', 'hybrid'); setEnv('AVIATION_STACK_KEY', 'test-only-placeholder'); setEnv('FLIGHT_POSITION_PROVIDERS', undefined);
    const now = Date.now();
    const before = globalThis.fetch;
    try {
        globalThis.fetch = fallbackFetch(now, schedule('BA487', now - 5 * 60_000, now + 130 * 60_000, '4008F4'), url => url.includes('/v2/hex/')
            ? { now, ac: [{ ...onRoute(now, '4008f4', 'BAW457V'), lat: 40.54, lon: -3.57, gs: 160, alt_baro: 2000 }] } : null);
        const result = await getFlightDataServer('BA487');
        assert.equal(result.liveData.latitude, 40.54);
        assert.match(result.liveData.remainingTime ?? '', /^2h (9|10)m$/);
        assert.ok(result.dataQuality.warnings.includes('Time remaining is based on the scheduled arrival.'));
    } finally { globalThis.fetch = before; }
});

test('adsb.fi is not called when adsb.lol answered, and serves the aircraft-id lookup when adsb.lol is rate-limited', async () => {
    setEnv('DATA_SOURCE', 'hybrid'); setEnv('AVIATION_STACK_KEY', 'test-only-placeholder'); setEnv('FLIGHT_POSITION_PROVIDERS', undefined);
    const now = Date.now();
    const urls: string[] = [];
    const before = globalThis.fetch;
    try {
        globalThis.fetch = (async (input: RequestInfo | URL) => {
            const url = String(input); urls.push(url);
            if (url.includes('aviationstack.com')) return json(schedule('BA489', now - 60 * 60_000, now + 50 * 60_000, '4008F5'));
            if (url.includes('api.adsb.lol/v2/callsign/')) return json({ now, ac: [] });
            if (url.includes('api.adsb.lol/v2/hex/')) return new Response('rate limit exceeded', { status: 429, headers: { 'retry-after': '30' } });
            if (url.includes('opendata.adsb.fi/api/v2/hex/4008f5')) return json({ now, ac: [onRoute(now, '4008f5', 'BAW46EZ')] });
            return referenceCsv(url) ?? new Response('', { status: 404 });
        }) as typeof fetch;
        const result = await getFlightDataServer('BA489');
        assert.equal(result.liveData.latitude, 47.07);
        assert.equal(result.dataSources.position, 'adsb.fi');
        assert.equal(urls.some(u => u.includes('opendata.adsb.fi/api/v2/callsign')), false, 'callsign search answered by adsb.lol');
    } finally { globalThis.fetch = before; }
});

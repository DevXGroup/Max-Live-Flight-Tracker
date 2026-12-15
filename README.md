<div align="center">

# Live Flight Tracker

**Type a flight number. See where that plane is right now on a map.**

A free, open-source flight tracker built with Next.js. No ads, no account, no API key needed to run it.

[![Live demo](https://img.shields.io/badge/live%20demo-flight.devxgroup.io-2563eb?style=flat-square)](https://flight.devxgroup.io)
[![CI](https://img.shields.io/github/actions/workflow/status/DevXGroup/Max-Live-Flight-Tracker/ci.yml?branch=main&style=flat-square&label=checks)](https://github.com/DevXGroup/Max-Live-Flight-Tracker/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-16a34a?style=flat-square)](LICENSE)
[![Next.js 16](https://img.shields.io/badge/Next.js-16-000000?style=flat-square&logo=nextdotjs)](https://nextjs.org)
[![Stars](https://img.shields.io/github/stars/DevXGroup/Max-Live-Flight-Tracker?style=flat-square)](https://github.com/DevXGroup/Max-Live-Flight-Tracker/stargazers)

[**Try it live**](https://flight.devxgroup.io) · [Run it locally](#run-it-in-2-minutes) · [How the data works](#where-the-data-comes-from) · [Contribute](CONTRIBUTING.md)

<img src="docs/readme/hero.png" alt="Live Flight Tracker showing United flight UAL1759 from Kona to Denver: altitude 37,000 ft, ground speed 493 knots, plane on a dark map with the route drawn, desktop and phone views" width="100%">

</div>

## Why this exists

Big flight trackers are slow and full of ads when all you want is one answer: **where is this one flight right now?** This app answers only that, with a clean map and free community data.

## What you get

| | |
|---|---|
| **Search by flight number** | `BA36`, `UAL1759`, `WN1781`: airline (IATA) or call sign (ICAO) codes both work. |
| **Live position on a map** | Plane icon pointed the way it is flying, dashed route from origin to destination, Leaflet + OpenStreetMap. |
| **Flight details** | Altitude, ground speed, heading, aircraft type and registration when the feed has them. |
| **Trip details** | Departure and arrival airports, times in each airport's own time zone, gate and terminal when a schedule source provides them. |
| **Honest about gaps** | A missing value shows "Unavailable". Nothing is guessed or invented, and a reference route is labeled as unconfirmed. |
| **Works on a phone** | Same layout, stacked for small screens. |
| **No keys to start** | The default data source (adsb.lol) is free and needs no account. |

## Run it in 2 minutes

You need Node.js 20 or newer.

```bash
git clone https://github.com/DevXGroup/Max-Live-Flight-Tracker.git
cd Max-Live-Flight-Tracker
npm ci
npm run dev
```

Open http://localhost:3000 and search a flight that is in the air right now (any busy route works, for example `UAL1759` or `BA36`).

| Command | What it does |
|---|---|
| `npm run dev` | Start the dev server on port 3000 |
| `npm test` | Provider and data-contract tests (no keys, no network) |
| `npm run lint` | ESLint |
| `npm run build` then `npm run start` | Production build and serve |

### Deploy your own

It is a standard Next.js app, so it deploys to Vercel, Netlify, Docker or any Node host with no extra setup:

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2FDevXGroup%2FMax-Live-Flight-Tracker)

## Configuration (optional)

Everything works with no config. Copy `.env.example` to `.env.local` only if you want more:

| Variable | Default | Use it for |
|---|---|---|
| `DATA_SOURCE` | `adsb-lol` | `hybrid` adds schedule data (gates, terminals, times) from AviationStack. |
| `AVIATION_STACK_KEY` | empty | Your own [AviationStack](https://aviationstack.com) key, needed for `hybrid`. Read only on the server, never sent to the browser. |
| `FLIGHT_POSITION_PROVIDERS` | empty | Extra position feed `airplanes.live`, only if its terms allow your use. adsb.fi is always the backup feed. |

Keys stay on the server: the browser only talks to `src/app/api/flight/route.ts`.

## Where the data comes from

<img src="docs/readme/map.png" alt="Map view: the plane between Kona and Denver with the dashed route line" width="100%">

| Data | Source | License |
|---|---|---|
| Live aircraft position, speed, altitude | [adsb.lol](https://www.adsb.lol/), a community network of ADS-B receivers | [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/) |
| Live position backup when adsb.lol is down or rate-limited | [adsb.fi](https://adsb.fi/) open data, 1 request per second | Personal, non-commercial use; credit adsb.fi |
| Reference routes and airport locations | [Virtual Radar Server standing data](https://github.com/vradarserver/standing-data) | CC0 |
| Schedule, gate, terminal (optional) | [AviationStack](https://aviationstack.com), your own key | Their terms |
| Map tiles | [OpenStreetMap](https://www.openstreetmap.org/copyright) via Leaflet | ODbL |

When the radio callsign differs from the flight number (common for BA, easyJet, Ryanair, Iberia), the app finds the plane by the aircraft id or tail number from the schedule, or by searching along the route. With no schedule it still shows the usual route. Community feeds are best effort: a flight over the ocean or far from receivers may show no live position. The full field-by-field contract is in [docs/FLIGHT-DATA-CONTRACT.md](docs/FLIGHT-DATA-CONTRACT.md), and the data flow is drawn in [docs/diagrams/flight-data-flow.png](docs/diagrams/flight-data-flow.png).

## How it is built

| Layer | Choice |
|---|---|
| Framework | Next.js 16 (App Router), React 19, TypeScript |
| Map | Leaflet + react-leaflet, OpenStreetMap tiles |
| Styling and motion | Tailwind CSS 4, Framer Motion, lucide-react icons |
| Data | Server route that merges position, route and schedule sources into one typed contract (`src/lib/flight-types.ts`) |
| Tests | Node test runner over the providers and normalizers (`tests/`) |

```
src/
  app/page.tsx              search page and results
  app/api/flight/route.ts   server API, the only place keys are read
  lib/flight-server.ts      provider orchestration
  lib/flight-types.ts       the data contract the UI reads
  lib/flight-route-reference.ts  pinned reference routes
  lib/airports.ts           airport coordinates
tests/                      provider and contract tests
```

## Contributing

Issues and pull requests are welcome. Good first areas: more airports in the reference data, a "share this flight" link, offline-friendly caching, and accessibility checks on the map. Read [CONTRIBUTING.md](CONTRIBUTING.md) to get started, and [SECURITY.md](SECURITY.md) to report a security problem privately.

If this saved you a trip to an ad-filled tracker, a star helps other people find it.

## License

Code: [MIT](LICENSE) © DevX Group LLC. Flight and map data keep their own licenses (table above).

---

<div align="center">

Built by [DevX Group LLC](https://devxgroup.io/open-source), a San Diego software studio. See our other [open-source projects](https://devxgroup.io/open-source).

</div>

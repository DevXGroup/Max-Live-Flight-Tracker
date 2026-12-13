# Live Flight Tracker: Claude Project Instructions

Read in this order: `BRIEF.md`, `BACKLOG.md`, `docs/DECISIONS.md` (if it exists), then this
file.

## What this is

Next.js app that tracks a single flight live on a map. See `BRIEF.md` for the full picture.

## Stack

- Next.js 16 App Router, React 19, TypeScript, Tailwind v4
- Maps: `react-leaflet` (2D) and `react-globe.gl` / `three` (3D globe)
- Data: adsb.lol live observations (ODbL), pinned VRS CC0 route references, optional
  permitted AviationStack operational enrichment. See `docs/FLIGHT-DATA-CONTRACT.md`.
  Amadeus Self-Service and FlightAware scraping are disconnected historical integrations.
- `framer-motion` for animation

## Run / build

- `npm run dev`, local dev server
- `npm run build`, production build
- `npm run lint`, ESLint
- `npm test`, provider and contract regressions
- Before push: test, lint, build, production dependency audit and ship-gate. Pushing main
  can update the public Vercel site, so obtain production-release approval first.

## Hard rules

- **No API keys in client code.** All third-party calls go through
  `src/app/api/flight/route.ts` server-side. Never add `NEXT_PUBLIC_` in front of a key that
  isn't meant to be public, this was a real bug fixed in commit `7981093`.
- **This is not a Parlin, nutrify, or devx-web asset.** Don't cross-import keys, branding, or
  code from other DevX projects.
- **`.env.local` is gitignored and must stay that way.** Never commit real API keys.
- Deploy target: Vercel, `flight.devxgroup.io`. No pricing, checkout, or payment code belongs
  here, this project is free, not a product.

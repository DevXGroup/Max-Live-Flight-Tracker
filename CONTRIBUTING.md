# Contributing to Live Flight Tracker

Thanks for helping. Small, focused pull requests get merged fastest.

## Set up

```bash
git clone https://github.com/DevXGroup/Max-Live-Flight-Tracker.git
cd Max-Live-Flight-Tracker
npm ci
npm run dev
```

No API key is needed. The default data source is adsb.lol.

## Before you open a pull request

```bash
npm test
npm run lint
npm run build
```

All three run in CI on every pull request and must pass.

## Ground rules

- **Never invent data.** If a source does not give a value, the UI shows "Unavailable". Do not estimate arrival times or positions from a schedule.
- **Keys stay on the server.** Read secrets only in `src/app/api/flight/route.ts` and `src/lib/flight-server.ts`. Never give a key a `NEXT_PUBLIC_` name.
- **Respect data licenses.** A new data provider needs terms that allow this use. Link the terms in your pull request.
- **Keep the contract.** UI code reads `src/lib/flight-types.ts`. If you change a field, update `docs/FLIGHT-DATA-CONTRACT.md` and add a test in `tests/`.
- Commit messages use `type(scope): subject`, for example `feat(map): show altitude trail`.

## Good first issues

Look for the [`good first issue`](https://github.com/DevXGroup/Max-Live-Flight-Tracker/labels/good%20first%20issue) label. Ideas: more airports in the reference data, a share-this-flight link, keyboard and screen reader checks on the map.

## Conduct

Be kind and specific. Harassment or personal attacks get you removed from the project. Report problems to support@devxgroup.io.

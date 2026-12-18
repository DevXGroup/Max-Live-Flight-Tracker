---
project: max-live-flight-tracker
name: Live Flight Tracker
status: live
updated: 2026-12-18
health: healthy
where_we_are: "2026-12-15: callsign-mismatch failovers (aircraft id, tail number, route search, reference route) and AviationStack local-time fix. Live BA460/BA458 tracked. See docs/FLIGHT-DATA-CONTRACT.md Failover order."
todos:
  - id: oss-launch
    priority: P1
    title: "Open-source launch: social preview image, good-first-issue tickets, Show HN and awesome-list submissions"
    why: "2026-12-07 polish added MIT LICENSE, README with hero images, CONTRIBUTING, SECURITY, issue templates and repo topics. Traction needs the launch steps in powerkit/docs/OPEN-SOURCE-PLAN.md; posting needs Max's yes."
    owner: claude
  - id: shared-rate-limit
    priority: P3
    title: "Shared rate limit for /api/flight (Vercel Firewall rate rule on /api/flight)"
    why: "2026-12-18: /api/flight has a 20/min per-IP limiter, but it is per serverless instance (no shared store in this repo). A Vercel Firewall rate-limit rule gives one shared ceiling with no code; it is a project setting change, so record it in powerkit cleanups when added."
    owner: claude
  - id: add-monitoring
    priority: P2
    title: "Add basic uptime or error monitoring for the live site"
    why: "The public site needs a useful provider-error/lookup health alert beyond homepage availability. A green homepage does not prove fresh aircraft observations. Do not add tracking or paid monitoring without a scoped decision."
    owner: max
  - id: dev-linter-minimatch-advisory
    priority: P2
    title: "Update the linter chain when a compatible minimatch fix is released"
    why: "After non-forced compatible updates, npm audit reports seven moderate development-only advisories in the TypeScript ESLint/minimatch chain. The patched minimatch major is outside the current upstream dependency range. Production audit is clean. Do not force a toolchain override without testing and a scoped decision."
    where: "package-lock.json"
    owner: max
  - id: vault-aviationstack-key
    priority: P2
    title: "Record the AviationStack key in the canonical vault"
    why: "Production has the owner-authorized server-side AVIATION_STACK_KEY configuration, but the credential was not added to the PowerKit vault during release. Follow the approved vault process for future sync and recovery. Never write or reveal the value in project files."
    owner: max
  - id: decide-project-future
    priority: P3
    title: "Decide whether this stays a standalone free tool or folds into a bigger feature"
    why: "It works and is live, but has no monetization and no stated long-term purpose beyond 'useful side project.' Worth a deliberate call so it doesn't drift into unmaintained-but-public limbo."
    owner: max
  - id: badge-early-delayed
    priority: P3
    title: "Card shows Early and Delayed badges together when departure was late but arrival is early"
    why: "Seen on BA460 2026-12-15 after the time fix. Both are true (late departure, early arrival estimate) but read as a contradiction. Label which end each refers to."
    where: "src/components/FlightCard.tsx"
    owner: claude
completed:
  - id: independent-free-fallback
    done: 2026-12-15
    title: "Automatic second live feed"
    outcome: "adsb.fi is now the automatic backup when adsb.lol fails or rate-limits (Max's call: low-traffic, mostly personal use fits its non-commercial terms). 1 req/s spacing, 429 cooldown, map credit with link."
    docs: "docs/FLIGHT-DATA-CONTRACT.md"
  - id: callsign-mismatch-failover
    done: 2026-12-15
    title: "Find flights whose radio callsign differs from the flight number, fix AviationStack local times"
    outcome: "BA flights showed Unavailable: BA flies as BAW46EZ-style callsigns and AviationStack times were shifted by the UTC offset. Added aircraft id, tail number and VRS-confirmed route-search failovers, reference-route minimum result, position-based progress and time left. 42 tests pass; live BA460/BA458 tracked locally. See docs/TEST-LEDGER.md."
    docs: "docs/FLIGHT-DATA-CONTRACT.md"
  - id: flight-provider-repair-release
    done: 2026-11-10
    title: "Release the verified replacement flight data contract"
    outcome: "Deployed dfc43013c499ff3faa9860967ce725ee1959fa6a to flight.devxgroup.io. Exact-SHA CI passed. Public SWA1781/WN1781 completed-flight lookups and UAL1759 live map lookup verified; see docs/TEST-LEDGER.md."
    docs: "docs/TEST-LEDGER.md"
  - id: init-version-control
    done: 2026-08-25
    title: "Put this under version control"
    outcome: "Repo is git-tracked with 30+ commits of real fixes (CORS, rate limiting, timezone math, credential exposure, geodesic paths). Verified via git log and clean working tree."
    docs: "BRIEF.md"
shipped_recently:
  - "Canvas-rendered background dots, animation skipped on mobile for performance."
  - "Dev server now allows LAN origins so mobile devices can hydrate it."
  - "Dropped browser-exposed fallback credentials for the flight API."
  - "Replaced Vercel default favicon with the app's own logo."
  - "Dark-themed map upgrade with curved (geodesic) flight paths."
---

# Live Flight Tracker backlog

Machine-readable state is the front matter above; the dashboard reads that. Prose below is
context for humans and never repeats a to-do.

## Where things stand

The 2026-11-09 audit found the old Amadeus test integration deprecated and unreliable
FlightAware scraping. The replacement is now deployed at `flight.devxgroup.io` from
`dfc43013c499ff3faa9860967ce725ee1959fa6a`. Exact-SHA CI and public SWA1781/WN1781 and
UAL1759 checks passed. Monitoring, a separate key-vault record, a compatible linter-chain
update, and the project-future decision remain open; see `docs/TEST-LEDGER.md`.

## Rejected / not resurrected

None recorded yet.

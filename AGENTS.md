# Live Flight Tracker

A Next.js app that tracks a single flight live on an interactive map.

Read in this order: `BRIEF.md`, `BACKLOG.md`, `CLAUDE.md`.

## Commands

- `npm run dev`, local dev server
- `npm run build`, production build
- `npm run lint`, ESLint
- `npm test`, provider/contract regressions
- `docs/FLIGHT-DATA-CONTRACT.md` owns current providers, mappings and missing-data behavior

## Rules that actually bite

- Never expose an API key to the client. All third-party flight data calls go through the
  server route at `src/app/api/flight/route.ts`, not directly from components.
- `.env.local` holds real keys and is gitignored. Never print its contents or commit it.
- This project has no pricing or checkout code. Don't add any without an explicit ask.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

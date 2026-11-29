# VayuMitra

[![CI](https://github.com/nilotpal-lab/PROMPTWARS_H2S/actions/workflows/ci.yml/badge.svg)](.github/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node.js >=22.0.0](https://img.shields.io/badge/node-%3E%3D22.0.0-brightgreen.svg)](package.json)

Urban Air Quality & Winter Smog Assistant built for **Hack2Skill x Google PromptWars (All-India Virtual Edition) — Challenge 6**.

**Live App**: [https://vayumitra-three.vercel.app/](https://vayumitra-three.vercel.app/)

VayuMitra helps Indian households plan daily routines around winter thermal inversions and indoor combustion spikes across **English (`en`)** and **Hindi (`hi`)**.

## Overview

- **Core vs Optional AI (`GEMINI_API_KEY`)**:
  - **Core features (no API key required)**: Official CPCB NAQI & CAQM GRAP staging, Open-Meteo Tier 0 AQI + PBL/wind forecasts (`past_days=1` yesterday delta + 48h outlook), daytime (`09:00–18:00 IST`) ventilation window detection, household dosimetry & indoor box simulator, mandatory under-2 infant mask & 230V 4-filter Corsi-Rosenthal safety rules, deterministic bilingual 3-anchor action plans, `.ics` reminders, printable fridge sheet, WhatsApp RWA brief, and grounded deterministic **Ask VayuMitra** replies.
  - **Optional AI enhancements (`GEMINI_API_KEY` set)**: `@google/genai` Interactions API narration on `POST /api/plan` and conversational grounded copilot replies on `POST /api/chat`, validated by strict JSON schema and post-LLM medical safety gates (falling back cleanly to deterministic bilingual output if unset, timed out, rate/quota-limited, or rejected).
- **Official CPCB NAQI & CAQM GRAP**: Continuous breakpoints for PM2.5, PM10, NO2, SO2, O3, and CO (`ug/m³` converted to `mg/m³`), six CPCB categories, and GRAP Stage I–IV+ badges.
- **PBL Ventilation Physics**: Computes the Ventilation Coefficient (`VC = PBL × windSpeed10mMs`), identifies nocturnal thermal inversions, and recommends daytime (`09:00–18:00 IST`) cross-ventilation windows.
- **Household Dosimetry & Safety Rules**: Models indoor PM2.5 box concentration (`tadka` exhaust, agarbatti/mosquito coils, dry `jhadu` sweeping, 24h sealing, HEPA/Corsi-Rosenthal CADR sizing), 3-slice daily inhaled dose, mandatory under-2 infant mask prohibition, 230V 4-filter Corsi-Rosenthal motor safety, and commute/RWA savings multipliers.
- **7-Tier Data & Fallback Strategy**:
  1. **Tier 0-A**: Open-Meteo Air Quality (`air-quality-api.open-meteo.com`, zero API key, includes `past_days=1` yesterday comparison and 48h tomorrow ventilation outlook)
  2. **Tier 0-B**: Open-Meteo Weather PBL & wind (`api.open-meteo.com`, zero API key) + Geocoding (`geocoding-api.open-meteo.com`) + browser **"Use My Location"** GPS lookup (`lat`/`lon` via `Permissions-Policy: geolocation=(self)`)
  3. **Tier 1-A**: Optional WAQI station feed (`api.waqi.info`, US EPA PM2.5 AQI inverted to `µg/m³`)
  4. **Tier 1-B**: Optional CPCB CAAQMS feed (`api.data.gov.in`, prioritized over WAQI)
  5. **Tier 2**: Optional NASA FIRMS VIIRS upwind fire alert (`firms.modaps.eosdis.nasa.gov`) for Indo-Gangetic Plain coordinates
  6. **User Calibration & Stale Cache**: Manual local monitor override (`calibratedAqi` / `calibratedPm25`) + bounded in-memory LRU/TTL fresh & stale fallback (`createTtlCache`, while optional Upstash Redis REST backs distributed rate limiting via `createDistributedRateLimiter`)
  7. **Deterministic Baseline**: Curated winter smog presets (`delhi-severe`, `igp-very-poor`, `coastal-moderate`, dynamically anchored to current IST hour) and deterministic bilingual plan/chat fallback when `GEMINI_API_KEY` is unset or rate/quota limits trigger

## Prerequisites, Scripts & Testing

- **Node.js**: `>=22.0.0`

```bash
npm ci                               # Install exact locked dependencies
npm start                            # Start Express server on PORT (loads .env if present)
npm run dev                          # Start server in watch mode
npm run sync:lib                     # Mirror lib/*.js into public/lib/*.js for browser imports
node scripts/sync-lib.mjs --check    # Verify public/lib/*.js matches lib/*.js
npm run lint                         # Run ESLint with --max-warnings 0 (incl. security rules)
npm run typecheck                    # Run TypeScript checkJs type checking (tsc -p jsconfig.json)
npm test                             # Run full node:test suite (test/*.test.js)
npm run test:e2e                     # Run end-to-end journey suite (test/e2e_journey.test.js)
npm run test:coverage                # Run node:test coverage with >=98% lines/funcs & >=94% branches thresholds
npm run check                        # Run npm run lint && npm run typecheck && npm test
```

## Environment Variables

Copy `.env.example` to `.env` for local runs (do not commit `.env`). None of the external keys are required to run VayuMitra locally.

| Variable | Default | Description |
| --- | --- | --- |
| `PORT` | `3000` | Local HTTP port for `server/index.js` |
| `TRUST_PROXY` | — | Set `TRUST_PROXY=1` to trust `X-Forwarded-*` headers behind a reverse proxy (auto-enabled when `VERCEL=1`, `FLY_APP_NAME`, or `RENDER` is set) |
| `GEMINI_API_KEY` | — | Optional `@google/genai` API key enabling AI-personalized `/api/plan` narration & `/api/chat` copilot; all core features and deterministic bilingual plan/chat run without it |
| `GEMINI_MODEL` | `gemini-3.5-flash-lite` | Allowlisted Gemini model (`/^gemini-[a-z0-9.-]+$/`) |
| `GEMINI_DAILY_CAP` | `400` | Daily circuit-breaker request cap for Gemini calls |
| `GEMINI_RPM_CAP` | `20` | Per-minute request cap for Gemini calls |
| `WAQI_API_KEY` | — | Optional Tier 1-A WAQI station token |
| `DATA_GOV_IN_API_KEY` | — | Optional Tier 1-B CPCB `data.gov.in` API key |
| `NASA_FIRMS_MAP_KEY` | — | Optional Tier 2 NASA FIRMS VIIRS map key (IGP airshed only) |
| `UPSTASH_REDIS_REST_URL` | — | Optional Upstash Redis REST endpoint for distributed rate limiting (`createDistributedRateLimiter`); AQI and plan TTL caches are bounded in-memory (`createTtlCache`) |
| `UPSTASH_REDIS_REST_TOKEN` | — | Optional Upstash Redis REST bearer token for distributed rate limiting (`createDistributedRateLimiter`) |

## API Endpoints

- `GET /api/health` — Returns `{ status, service, timestamp }` (`Cache-Control: no-store`).
- `GET /api/aqi` — Query by `preset` (`delhi-severe`, `igp-very-poor`, `coastal-moderate`), `city`, or `lat` + `lon`, with optional `calibratedAqi` (`1–999`), `calibratedPm25` (`0–1500`), and `lang` (`en` | `hi`). Rate-limited (`60/min`), edge-cached (`s-maxage=300, stale-while-revalidate=900`).
- `POST /api/plan` — Accepts household profiles, mask/purifier/room settings, indoor smoke toggles, commute swap, and RWA actions; returns calculated `snapshot`, `impact`, and a grounded Gemini or deterministic bilingual action plan (`16kb` JSON limit, `15/min`, `no-store`).
- `POST /api/chat` — Accepts `message` (`1–500` chars), `history` (up to `6` turns), `lang`, and optional household `context`; returns grounded metrics and safety-checked advice (`16kb` JSON limit, `15/min`, `no-store`).

## Repository Layout

```text
├── .github/workflows/ci.yml      # GitHub Actions CI (sync check, lint, typecheck, tests, coverage thresholds, audit)
├── api/index.js                  # Vercel serverless entrypoint (no port binding)
├── lib/                          # Pure isomorphic ES modules (zero Node/browser globals)
│   ├── aqi.js                    # CPCB NAQI, inverse converters, PBL calibration, presets
│   ├── impact.js                 # Indoor box model, 3-slice dosimetry, commute/RWA savings
│   ├── recommender.js            # Bilingual routine, 230V CR & medical guardrails, chat fallback
│   └── validation.js             # Input schemas, bounds, sanitization, prototype guards
├── server/                       # Express 5 app, caching, allowlisted HTTP client, Gemini/AQI services
├── scripts/sync-lib.mjs          # Zero-dep sync mirroring lib/*.js -> public/lib/*.js (--check in CI)
├── public/                       # Strict-CSP bilingual static frontend, synced lib/, & WebP diagrams
├── test/                         # node:test suites (domain, parity, cache/services, HTTP security, assets, axe-core UI)
│   └── e2e_journey.test.js       # Full HTTP + UI end-to-end user journey tests
├── .editorconfig                 # Editor formatting defaults (UTF-8, LF, 2-space indent)
├── .env.example                  # Sample environment variables
├── LICENSE                       # MIT license text
├── eslint.config.js              # ESLint 9 flat config (isomorphic / Node / browser split)
├── jsconfig.json                 # JSDoc/TypeScript checkJs configuration
├── package.json                  # Scripts and dependency manifest
├── sonar-project.properties      # SonarQube/SonarCloud source and exclusion settings
└── vercel.json                   # Buildless static output, /api rewrite, CSP & security headers
```

## License

Released under the [MIT License](LICENSE).

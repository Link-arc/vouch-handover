# Vouch Night-Shift Handover Service

Automated 07:00 morning handover generator for hotel front-desk operations. Ingests structured shift events and free-text relief logs (multilingual), reconciles threads across nights, enforces a strict `07:00` timezone cutoff, and guarantees 100% server-side source grounding.

## Features

- **`POST /handover`** — Action-first handover JSON (`act` → `pending` → `fyi`) with cross-night reconciliation (`still_open`, `newly_resolved`, `new_tonight`, `resolved_earlier`), verbatim `sources`, and explicit `warnings`.
- **Browser View (`/`)** — Lightweight, XSS-safe (`textContent` only) morning manager UI with date presets (`2026-05-29`, `2026-05-30`, custom date), clickable Source Evidence inspector, editable payload drawer, and Loading / Error / Retry states.
- **100% Grounding Post-Validation** — Server builds the authoritative `sources` catalog from raw input, strips hallucinated `refs`, drops ungrounded items, and applies a deterministic `prior_history` state guard.
- **Security & Observability** — Untrusted-data prompt framing (anti prompt-injection), strict Zod validation (`400`), clean AI error handling (`502`), CSP & security headers, and single-line structured JSON logs (`hotel`, `morningDate`, `reason`).

## Quick Start (Local)

```bash
npm install
cp .env.example .env
# Edit .env and set GEMINI_API_KEY=your_key
npm run dev
```

Open **http://localhost:3000** in your browser.

## Quality Gate & Tests

```bash
npm run typecheck
npm test
npm run build
```

## Live Deployment

- **Browser View:** https://vouch-handover-dusky.vercel.app
- **API Endpoint:** `POST https://vouch-handover-dusky.vercel.app/handover`
- **Health Check:** https://vouch-handover-dusky.vercel.app/health

## Sample `curl` Commands

Replace the base URL with `http://localhost:3000` when testing locally.

### 1. Generate handover from sample data (`2026-05-30`)

```bash
node -e '
const fs = require("fs");
const e = JSON.parse(fs.readFileSync("data/events.json", "utf8"));
const p = fs.readFileSync("data/night-logs.md", "utf8");
console.log(JSON.stringify({ hotel: e.hotel, events: e.events, proseText: p, morningDate: "2026-05-30" }));
' | curl -s -X POST https://vouch-handover-dusky.vercel.app/handover \
  -H "Content-Type: application/json" \
  --data-binary @-
```

### 2. Empty feed (`200 OK` with explicit warning)

```bash
curl -s -X POST https://vouch-handover-dusky.vercel.app/handover \
  -H "Content-Type: application/json" \
  -d '{
    "hotel": { "id": "lumen-sg", "name": "Lumen Boutique Hotel", "timezone": "+08:00" },
    "events": [],
    "proseText": "",
    "morningDate": "2026-05-30"
  }'
```

### 3. Invalid request (`400 Bad Request`)

```bash
curl -i -X POST https://vouch-handover-dusky.vercel.app/handover \
  -H "Content-Type: application/json" \
  -d '{
    "hotel": { "id": "lumen-sg", "name": "Lumen Boutique Hotel", "timezone": "+08:00" },
    "events": [],
    "proseText": "",
    "morningDate": "2026-02-30"
  }'
```

## Deploy (Render / Railway)

This repo includes [render.yaml](render.yaml) for one-click Render deployment:

1. Push repository to GitHub (never commit `.env`).
2. Create a new **Web Service** (or Blueprint) in Render/Railway connected to this repo:
   - **Build Command:** `npm ci && npm run build`
   - **Start Command:** `npm start`
   - **Health Check Path:** `/health`
3. Set Environment Variable `GEMINI_API_KEY` (and optionally `GEMINI_MODEL=gemini-2.5-flash`).
4. Verify live deployment with `GET <LIVE_URL>/health`, open `<LIVE_URL>` in a browser, and run the `curl` command above against `<LIVE_URL>/handover`.

## Documentation

- [AGENTS.md](AGENTS.md) — Architecture, invariants, security rules, and commands.
- [DECISIONS.md](DECISIONS.md) — Engineering tradeoffs, reconciliation & grounding design, AI verification log, and next steps.

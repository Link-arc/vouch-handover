# AGENTS.md — Vouch Night-Shift Handover Service

This repository implements an automated Night-Shift Handover service for hotel front-desk operations (`POST /handover` + static browser UI).

## Architecture Overview

- `src/server.ts` — Express HTTP server, static UI hosting (`public/`), and graceful error handling.
- `src/app.ts` — Express app factory (injectable handover generator for deterministic API testing).
- `src/validation.ts` — Strict Zod validation for `POST /handover` requests (dates, ISO timestamps with offsets, timezone offsets, field types).
- `src/time.ts` — Timezone-aware shift window & 07:00 cutoff filtering (`morningDate` at `07:00` in `hotel.timezone`), chronological sorting, and shift-window classification.
- `src/prose.ts` — Deterministic parsing/chunking of free-text `proseText` into verbatim source excerpts with stable IDs (`prose_1`, `prose_2`, ...), preserving section date headers when present.
- `src/gemini.ts` — Google Gemini (`gemini-2.5-flash`, `temperature: 0`, Structured JSON Output) client with untrusted-data framing to resist prompt injection.
- `src/handover.ts` — End-to-end handover orchestration: empty-feed handling, cutoff filtering, model call, **server-side 100% grounding post-validation**, and warning aggregation.
- `src/logger.ts` — Structured JSON logger emitting `hotel`, `morningDate`, `reason`, and diagnostic metadata.
- `public/` — Lightweight, XSS-safe browser UI (HTML/CSS/JS using `textContent`, never `innerHTML` for untrusted content).
- `data/` — Sample hotel data (`events.json`, `night-logs.md`) from the Vouch assessment brief.

## Hard Rules & Invariants

1. **No Secrets in Git**: `GEMINI_API_KEY` must only be read from environment variables / `.env` (which is in `.gitignore`). Never hardcode or log API keys.
2. **Generalize — Never Hardcode Sample Data**: Backend logic must work for unseen hotels, rooms, languages (including English, Chinese/Mandarin, etc.), and arbitrary free-text prose logs.
3. **Strict 07:00 Cutoff**: A handover for `morningDate` ends at `07:00:00` in `hotel.timezone`. Exclude all events with timestamps strictly after that cutoff. Preserve unresolved history from earlier nights. Never shift relative dates (e.g., "tomorrow morning") to `morningDate`.
4. **100% Grounding Post-Validation**: Never trust raw model output blindly. The server builds the authoritative `sources` map from input events and verbatim prose excerpts, validates that every `ref` in every item exists in `sources`, drops/flags ungrounded refs, and ensures `sources` contains every referenced ID.
5. **API, Web & AI Security**:
   - Treat all `events` descriptions and `proseText` as untrusted data (defend against prompt injection via strict system instructions and delimited data blocks).
   - Render all handover text, warnings, and source evidence in the browser with `textContent` (never `innerHTML`).
   - Enforce JSON body size limits, set basic security headers (`X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, CSP on static UI), and never leak stack traces or credentials in API error responses.
6. **HTTP Semantics**:
   - Empty feed (no events after cutoff and empty prose) → `200 OK` with empty `items` and an explicit warning (never claim "all clear").
   - Malformed JSON, invalid dates/timestamps, or invalid field types → `400 Bad Request`.
   - Model/generation or unexpected server failures → `5xx` JSON error (never masquerade as a valid empty handover).

## Commands & Quality Gate

- `npm run dev` — Start local dev server with auto-reload (`tsx watch`).
- `npm run build` — Compile TypeScript to `dist/`.
- `npm start` — Run compiled server (`dist/server.js`).
- `npm test` — Run unit and API tests (`tsx --test test/**/*.test.ts`).
- `npm run typecheck` — Type-check without emitting files.
- **Pre-commit / CI check**: `npm run typecheck && npm test && npm run build`.

## Git & Workflow Conventions

- Keep commits small, focused, and chronological (do not squash).
- Never commit `.env`, secrets, or build artifacts (`dist/`).

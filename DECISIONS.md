# DECISIONS.md — Night-Shift Handover Service

**Session Log:** Started `2026-12-28 14:44 WIB (+07:00)` (2-hour focused build).

---

## 1. What I Built vs. What I Deliberately Skipped

### Built
- **Data-driven REST API (`POST /handover`, `GET /health`, `GET /api/sample`)** in Node.js + TypeScript + Express, hotel-agnostic and ready for unseen inputs across languages (English, Mandarin, etc.).
- **Strict request validation (`src/validation.ts`)** using Zod: rejects malformed JSON, invalid calendar dates (e.g. `2026-02-30`), timestamps missing timezone offsets, invalid timezones, and wrong field types with `400 Bad Request`.
- **Deterministic 07:00 shift cutoff & chronological normalization (`src/time.ts`)**: supports fixed UTC offsets (`+08:00`, `+09:00`, `Z`) and IANA timezones (`Asia/Singapore`), excludes all events strictly after `morningDate 07:00:00` in `hotel.timezone`, sorts out-of-order events chronologically, and tags each event as `current_shift` vs `prior_history`.
- **Deterministic prose chunker (`src/prose.ts`)**: splits free-text/Markdown night logs into verbatim excerpts (`prose_1`, `prose_2`, …) while preserving section headers as `sectionContext` so relative dates remain anchored to their original night.
- **Gemini `gemini-2.5-flash` (`temperature: 0`) Structured JSON Output (`src/gemini.ts`)** with untrusted-data delimiting (`<UNTRUSTED_HOTEL_LOGS>`) to defend against prompt injection.
- **Server-side 100% grounding post-validation & deterministic state guard (`src/handover.ts`)**: builds the authoritative `sources` map verbatim from input, strips hallucinated `refs`, drops ungrounded items, downgrades misclassified `newly_resolved` items whose resolving event is in `prior_history`, returns `200` + explicit `warnings` on empty feeds (never "all clear"), and returns `502` on AI generation failures (never masquerading as an empty handover).
- **Structured JSON logging (`src/logger.ts`)**: single-line JSON logs including `hotel`, `morningDate`, `reason`, and diagnostic metrics.
- **XSS-safe browser view (`public/`)**: date presets (`2026-05-29`, `2026-05-30`) + custom date picker, editable payload drawer, action-first grouping (`Act Now` → `Pending` → `FYI`), clickable source evidence inspector, Loading/Error/Retry states, strict security headers (CSP, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`), and 100% `textContent` rendering (zero `innerHTML`).
- **Automated tests & CI (`test/`, `.github/workflows/ci.yml`)**: 20 unit and HTTP API tests covering validation, cutoff, prose parsing, grounding post-validation, state guard, XSS safety, and error handling.

### Deliberately Skipped (and Why)
- **Database / stateful persistence**: `POST /handover` is stateless by contract (input arrives per request). Skipping DB setup preserved time for grounding accuracy, testing, and deployment.
- **Authentication / multi-tenant rate limiting**: Not required by the brief and would block `curl` evaluation; left for hours 3–6.
- **Heuristic prose date-cutoff filtering for yearless headings**: Structured events are deterministically cut off at `07:00:00` via ISO timestamps, whereas free-text prose headings often omit years or use informal phrasing (e.g. `Wed 27 May → Thu 28 May`). Rather than risk false-positive drops on unseen prose formats, the server preserves `sectionContext` verbatim and relies on explicit anchoring rules; a stricter prose date parser is noted for hours 3–6.
- **Visual design polish / React build pipeline**: Plain static HTML/CSS/JS served by the same Express backend gives zero build-step friction, instant cold starts, and guarantees XSS safety via `textContent`.

---

## 2. How I Handle Reconciliation Across Nights

1. **Chronological normalization (`src/time.ts`)**: Events are filtered at `timestampMs <= cutoffMs` (`morningDate 07:00:00` in `hotel.timezone`) and sorted chronologically by `timestampMs`. This handles real-world out-of-order feeds (such as `evt_0014` appearing mid-array with a later date).
2. **Shift-window bucketing (`current_shift` vs `prior_history`)**: Using `previousCutoffMs = cutoffMs - 24h`, every event in `(previousCutoffMs, cutoffMs]` is tagged `current_shift`, and every event `<= previousCutoffMs` is tagged `prior_history`.
3. **Prose section anchoring (`src/prose.ts`)**: Each bullet/paragraph in `proseText` becomes a standalone verbatim excerpt carrying its Markdown heading (`sectionContext`) so multi-night relief logs stay anchored to the night they were written.
4. **Thread consolidation + deterministic state guard (`src/gemini.ts`, `src/handover.ts`)**: The model merges all events and prose excerpts about the same room/guest/issue into a single handover item citing all contributing `refs`. Afterwards, the server enforces deterministic ordering (`act` → `pending` → `fyi`) and a timestamp-based state guard that downgrades `newly_resolved` to `resolved_earlier` whenever all cited resolved events occurred in `prior_history`.

---

## 3. Keeping Every Statement Grounded & Handling Incomplete/Contradictory Input

Because this workflow runs unattended across hundreds of hotels, grounding is enforced in **four layers** rather than trusting the model alone:

1. **Authoritative server-side `sources` catalog**: The model never generates source text. The server constructs `sources` directly from the verbatim `event.description` and verbatim `proseText` excerpts.
2. **Constrained generation (`temperature: 0` + `responseSchema` + untrusted-data framing)**: Gemini is constrained to a strict JSON schema, explicitly instructed to treat everything inside `<UNTRUSTED_HOTEL_LOGS>` as data (neutralizing prompt-injection notes like `evt_0026`), preserve relative dates tied to their original entry, and flag contradictions/incomplete details in `warnings`.
3. **Server-side post-validation (`src/handover.ts`)**: Every `ref` returned by the model is checked against the server's `sourceCatalog`. Any hallucinated `ref` is stripped and flagged in `warnings`; any item left with zero valid `refs` is dropped and flagged in `warnings`. Every `ref` in the final response is guaranteed to exist in `sources`.
4. **Safe failure semantics**: Empty feeds (or feeds where all events fall after 07:00 and prose is empty) short-circuit before the model and return `200` with `items: []` and an explicit warning — never "all clear". Model or network failures return `502` JSON errors — never an empty handover.

---

## 4. Where AI Helped Most & One AI-Produced Output I Verified and Fixed

- **Where AI helped most**: Rapidly scaffolding the TypeScript + Zod + Express + `@google/genai` structured-output pipeline, writing focused unit/API tests, and building an XSS-safe vanilla JS UI without framework overhead.
- **One AI-produced output verified and corrected**:
  - **What I checked it against**: After completing the initial prompt and pipeline (`116a69b`), I ran a live verification script against `data/events.json` and `data/night-logs.md` for both `2026-05-29` and `2026-05-30` (`npx tsx --env-file=.env .../verify-live.ts`) and manually audited every item against the raw source entries and the brief's rules.
  - **Result of first run (bugs caught)**:
    1. On `2026-05-30`, the model still classified the 2nd-floor corridor leak (`evt_0008`, `prose_6`, `evt_0013` resolved at `2026-05-29T00:10+08:00`) as `newly_resolved` instead of `resolved_earlier`.
    2. On `2026-05-29`, the model shifted `"明天一早"` in `prose_11` (logged Wed 27 → Thu 28 May) to `"departs early this morning"`, and on `2026-05-30` shifted `"tomorrow morning"` in `evt_0014` (`2026-05-30T00:45+08:00`) to `"checks out this morning"` without flagging the date ambiguity.
  - **Correction & verification**: I tightened the relative-date anchoring and `shiftBucket` rules in `src/gemini.ts`, added a general server-side deterministic state guard in `src/handover.ts` (commit `fd0acff`), and added a regression unit test in `test/core.test.ts` (commit `cae0508`). Re-running `npm run typecheck && npm test && npm run build` passed **20/20 tests**, and re-running the live verification confirmed `evt_0013` now outputs `resolved_earlier` on `2026-05-30` while `prose_11` emits an explicit ambiguous relative-date warning.

---

## 5. What I Would Do in Hours 3–6

1. **Claim-level grounding verification**: Add a lightweight second-pass verifier (or deterministic entity/number checker) that validates room numbers, monetary amounts, and dates in each `item.text` against its cited `sources[ref].text`, catching subtle paraphrases even when `refs` are valid.
2. **Prose section date cutoff parser**: Parse explicit calendar dates in multi-night prose headers (with safe fallback when yearless/ambiguous) so future-dated prose sections are excluded deterministically alongside structured events.
3. **Production reliability for hundreds of hotels**: Request timeouts, bounded retries with exponential backoff on transient 429/503 Gemini errors, idempotency/caching keyed by `(hotel.id, morningDate, hash(payload))`, and API key auth + rate limiting.
4. **Golden evaluation suite**: Expand CI with an optional nightly eval harness across synthetic unseen hotels (multi-timezone, DST boundaries, Japanese/Indonesian/Mandarin/Spanish logs, adversarial prompt injections) to detect prompt regressions before deploy.

---

## 6. One Thing That Surprised Me

Even with `temperature: 0`, strict JSON schema enforcement, and explicit `shiftBucket` tags (`current_shift` vs `prior_history`), the LLM still leaked `newly_resolved` onto the following day's handover (`2026-05-30`) because the source text itself ended with `"Resolved."`. That reinforced a core production lesson: **use the model for unstructured synthesis and multilingual thread-linking, but enforce temporal invariants (`07:00` cutoff, `sources` verbatim map, `ref` membership, and `prior_history` state guards) deterministically in server code.**

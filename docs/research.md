# v0.2 survey — what exists, what we adopt, and why

Date: 2026-08-31. Question: which open-source recorder tech best addresses the v0.1 limits
(selector quality, SPA navigations, frame paths, masking, hover, scroll fidelity)?

## Surveyed

### Chromium DevTools Recorder (`devtools-frontend/front_end/panels/recorder/injected/`, BSD-3)

The engine that produces the exports our pipeline consumes. Read at source; findings:

- **Selector order** is `aria, css, xpath, pierce, text` (custom attribute configured →
  css-first). **Adopted verbatim.**
- **CSS attribute priority**: `data-testid, data-test, data-qa, data-cy, data-test-id,
  data-qa-id, data-testing`. **Adopted verbatim.**
- **ARIA selectors are computed through browser-internal bindings** —
  `computeARIASelector(node, bindings)` calls native `getAccessibleName()` /
  `getAccessibleRole()` exposed by the DevTools backend. A WebExtension content script has no
  such natives, so this half of the engine is **unportable**; a spec-compliant in-page accname
  implementation is required instead (see dom-accessibility-api below).
- **No uniqueness checking**: selectors are computed and shipped unverified. We keep our
  uniqueness checks — a strict improvement.
- **No scroll, hover, wheel, or pointer-move capture** (`RecordingClient.ts` listens to
  `keydown, beforeinput, input, keyup, pointerdown, click, auxclick, beforeunload` only). Our
  scroll capture already exceeds the reference; auto-hover is noise even upstream chose not to
  record — v0.2 adds a deliberate hover hotkey instead.
- Trusted-event filtering and clickable-target promotion mirror what we already do.

### `@puppeteer/replay` schema (Apache-2.0, read at source)

`assertedEvents` may attach to **every** user step. Therefore the upstream-correct
representation of an SPA route change is a `navigation` asserted event **on the step that
triggered it**, not a synthetic `navigate` step (which would force a full page load on replay).
**Adopted:** history-state updates within a short window attach to the previous step; otherwise
a real `navigate` step is recorded.

### `dom-accessibility-api` (MIT) — **adopted, vendored**

The W3C accname algorithm in pure JS (153/159 Chrome accname tests; the engine behind Testing
Library's role queries). Replaces the hand-rolled accessible-name heuristic — the single
biggest v0.1 selector-quality gap (≈⅓ aria coverage on the first real recording).

### `@medv/finder` (MIT) — **adopted, vendored**

Optimal unique-per-page CSS selector generation, 1.5 kB, with filter hooks that take the
DevTools attribute priority list and our stable-class rules. Replaces the hand-rolled CSS path
builder; uniqueness becomes guaranteed instead of best-effort. (Also the approach the
15k-star, now-deprecated `checkly/headless-recorder` WebExtension validated.)

## Ruled out

- **rrweb (MIT)** — records DOM-mutation event streams for pixel-faithful session replay; the
  output model is wrong for us (steps, not streams) and converting mutation streams to
  Puppeteer steps is lossy research work. Its one directly relevant idea — input masking
  semantics (`maskAllInputs`, mask attributes) — is implemented natively in v0.2.
- **playwright-crx / Playwright codegen (Apache-2.0)** — embeds the Playwright server in an
  extension to emit Playwright scripts; wrong output format, megabytes of dependency, and its
  recorder is server-coordinated. Its getByRole-first philosophy is already ours via accname.
- **checkly/headless-recorder (MIT)** — deprecated 2022-12; architecture validation only.
- **Selenium IDE (Apache-2.0)** — legacy WebExtension recorder, its own command format.
- **DevTools export-plugin API** — receives the timing-less schema; verified unable to carry
  the enrichment this extension exists for.

## v0.3 addendum — resolving the "unresolvable" (2026-08-31)

Second pass, aimed at the remaining limits. Findings, each from a primary source:

- **The schema has a sanctioned extension point.** `CustomStep` is
  `{type: "customStep", name: string, parameters: unknown}` intersected with
  `StepWithTarget`/`StepWithFrame` (so it carries `frame`, `target`, `assertedEvents`).
  Wheel, drag, and upload therefore get a *legal* home as named custom steps —
  `hve-wheel`, `hve-drag`, `hve-upload` — instead of schema-breaking new types. A foreign
  `@puppeteer/replay` runner without a handler skips or rejects custom steps; that trade is
  explicit and recorded in the pipeline's format contract.
- **Trackpad pinch IS ctrl+wheel.** MDN, verbatim: "Zooming actions using the wheel or trackpad
  also fire `wheel` events (with `ctrlKey` set to true)." Capturing coalesced wheel bursts with
  the ctrl flag captures pinch-zoom on every desktop trackpad. (True touchscreen pinch remains
  out of scope for a desktop recorder.)
- **Trusted wheel replay exists in CDP, just not in the MCP tool surface.**
  `Input.dispatchMouseEvent` accepts `type: "mouseWheel"` with `deltaX`/`deltaY` and a Ctrl
  modifier bit; `Input.dispatchDragEvent`/`Input.setInterceptDrags` exist (experimental). The
  interim replay is a synthetic `WheelEvent` dispatch (untrusted — works wherever the app does
  not check `isTrusted`, which canvas zoom handlers rarely do); the exit is a wheel/drag tool
  ask on `chrome-devtools-mcp`.
- **Drag recording would exceed the state of the art, not chase it.** Playwright's codegen still
  cannot record drag-and-drop (open feature request microsoft/playwright#19892); DevTools
  Recorder doesn't either. v0.3 records both native HTML5 DnD (`dragstart`/`drop`) and
  JS/pointer drags (pointer-down → sustained movement → up, with waypoints), with guards
  against text-selection and scrollbar false positives and suppression of the phantom click.
- **`target` is a free string, default `"main"`.** v0.3 binds it to the acting tab's URL: tabs
  opened from the session tab are armed automatically, their steps carry `target`, and replay
  selects the matching page after the step that opened it.
- **Per-key rhythm is a biometric.** Keystroke-dynamics research (Monrose/Rubin lineage; NDSS
  "I can be You"; explicit obfuscation work on inter-keystroke intervals) shows raw timings
  identify people. v0.3 records `hve.keyTimes` as inter-key deltas **quantized to 20 ms** and
  capped, with a popup toggle to disable rhythm capture entirely — the obfuscation literature's
  own mitigation, applied at capture time.
- **Store signing** is automated up to the credential boundary: `web-ext lint` (Mozilla's
  official validator) in CI plus the packaged artifact; the upload itself requires the store
  accounts and stays a human step.

## Build posture

Both vendored libraries ship as modules; MV3 content scripts are classic scripts. One dev-only
bundling pass (`npm run vendor`, esbuild → IIFE) produces `vendor/hve-vendor.js`, which is
**committed** — users still load unpacked with no toolchain, and the runtime stays buildless.
Licenses (MIT both) ride in the bundle banner.

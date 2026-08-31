# HVE Flow Recorder

A small cross-browser WebExtension (Chrome, Edge, Firefox — one codebase, no build step) that
records a browsing flow and downloads it as **DevTools-Recorder-compatible JSON** enriched with
real per-step timing. Its exports are the input format of the
[`hve-video-director`](https://github.com/nebrass/hve-video-director) capture pipeline, which
replays a recorded flow with human pacing while filming it.

## Why this exists when Chrome already ships a Recorder

The native Chrome/Edge DevTools Recorder works with the pipeline today — but three things it
cannot do:

1. **Timing.** DevTools records *steps*, never *rhythm*: exports carry no timestamps, and even
   its extension API only hands plugins the timing-less schema. This recorder captures the real
   pauses (`hve.t` per step), so a replay paces like you actually browsed instead of a
   synthesized approximation.
2. **Firefox.** No native recorder exists there; this extension is the same experience in all
   three browsers.
3. **Secrets.** DevTools records password fields in plaintext. This recorder exports them with
   an **empty value** and a note — the credential never enters the file. (Still: record after
   signing in, and replay over the pipeline's attached-session mode.)

You also get inline **annotations**: arm a `marker` or `note` in the popup and it attaches to
your next action — markers are reserved by the pipeline for future segmentation.

## Install (unpacked, all three browsers)

- **Chrome**: `chrome://extensions` → enable *Developer mode* → *Load unpacked* → this folder.
- **Edge**: `edge://extensions` → enable *Developer mode* → *Load unpacked* → this folder.
- **Firefox**: `about:debugging#/runtime/this-firefox` → *Load Temporary Add-on…* →
  select `manifest.json`. (Grant the host permission when prompted; Firefox treats
  `<all_urls>` as opt-in.)

## Use

1. Open the app you want to film, **sign in first**, and navigate to your starting point.
2. Click the extension → **Start recording this tab**. The badge shows `REC`.
3. Perform the flow deliberately — clicks, typing, scrolls, page navigations are captured with
   timestamps. Optionally attach a marker/note to the next action from the popup.
4. **Stop recording** → name it → **Download JSON**.
5. Drop the file into your video project's `recordings/` and validate it:

   ```bash
   python3 scripts/replay_flow.py plan --recording recordings/<name>.json --storyboard storyboard.md
   ```

   Then bind storyboard frames to it (`recording:` + optional `recording_steps: A-B`) and run
   the pipeline's Phase 2 — it presents the sanitized step brief for your consent and replays.

## Output contract

Baseline [Puppeteer Replay user-flow schema](https://developer.chrome.com/docs/devtools/recorder)
(`setViewport`, `navigate`, `click`, `doubleClick`, `change`, `keyDown`/`keyUp`, `scroll`) with
aria-first selectors (`aria/…`, CSS, `xpath//…`, `text/…`, `pierce/…` inside shadow DOM) and
same-origin `frame` index paths — plus one optional per-step namespace consumers may ignore:

```json
"hve": { "t": 8450, "dwellAfterMs": 900, "note": "open the region tile", "marker": "drill-start" }
```

`t` is milliseconds since recording start. Anything that only understands the baseline schema
can read these files; anything hve-aware paces with them.

## v0.5 — consent-first site access (what you must do for it to work)

Since v0.5 the extension holds **no site access at install** — the install dialog shows no
"read all your data" warning, and there are no content scripts declared in the manifest at all.
Instead:

1. The **first time you press Start recording**, the browser shows its own consent prompt
   ("Read and change all your data on all websites"). **You must choose Allow** — this is the
   required action; recording deliberately cannot begin without it, and the popup tells you so
   if you decline. The prompt only appears inside your click (browsers refuse permission
   requests outside a user gesture), so if you ever miss it, just press Start again.
2. The grant is **one-time and persistent** — no prompt on later recordings.
3. Capture scripts exist on pages **only during a session**: registered when you press Start,
   unregistered at Stop. Outside a recording, the extension injects nothing, anywhere. (During
   a session the files load browser-natively on navigations, but stay dormant in any tab that
   isn't part of your recording.)
4. **Revoking**: browser settings → the extension → Site access (or "Remove permission"). The
   next Start simply re-prompts. Revoking *mid-recording* halts capture on pages loaded from
   then on — the badge flips to `!` with a warning saying exactly that, so stop, re-grant, and
   retake rather than trusting a half-captured flow.

Firefox behaves the same way with its own prompt wording (it already treated `<all_urls>` as
opt-in in earlier versions, so this makes Chrome and Edge match).

## Permissions, honestly

- Site access (`<all_urls>`) is **optional and granted at first Start** — nothing at install,
  and no content scripts exist in the manifest at all; capture files are registered only while
  a session runs (see the v0.5 consent section above). Capture happens only in the tab you
  started (and tabs that flow opens), and nothing ever leaves the browser except the file you
  download.
- `tabs`, `webNavigation` — the recorded tab's navigations become `navigate` steps; tabs the
  flow opens are tracked (and show the recording chip too).
- `storage` (session) — the in-progress step list survives the service worker suspending.
- `scripting`, `alarms` — the heartbeat and self-heal: detect a capture script gone silent
  mid-recording and re-inject it rather than lose your steps quietly.

Full policy: [PRIVACY.md](PRIVACY.md). There is **no network code in this extension** — no
analytics, no telemetry, nothing transmitted, ever.

## Testing

Open `test/harness.html` (over `file://` is fine for the self-test; serve it locally to record
against it), run the **selector self-test** (now covering the vendored engines, finder
uniqueness, and shadow-DOM pierce selectors), then record the numbered actions and validate the
export with `replay_flow.py plan` — the password field and the `data-hve-mask` region must
export empty values, the double-click must appear once, the panel scroll must target the panel,
and a long page scroll should show waypoint steps before the settled endpoint.

## The v0.2 engine (research-driven — see `docs/research.md`)

The selector and capture design was rebuilt against a survey of Chromium's own DevTools
Recorder source, the `@puppeteer/replay` schema, and the recorder-extension ecosystem:

- **Accessible names/roles** come from the vendored
  [`dom-accessibility-api`](https://github.com/eps1lon/dom-accessibility-api) (MIT) — the
  spec-compliant accname engine behind Testing Library. (Chromium computes this half through
  browser-internal bindings no extension can call; this is the correct substitute.)
- **CSS selectors** come from the vendored [`@medv/finder`](https://github.com/antonmedv/finder)
  (MIT) — optimal, guaranteed-unique-per-page, configured with Chromium's exact attribute
  priority (`data-testid`, `data-test`, `data-qa`, `data-cy`, `data-test-id`, `data-qa-id`,
  `data-testing`) and stable-class filtering.
- **Selector order** mirrors Chromium's SelectorComputer verbatim: aria, css, xpath, pierce,
  text — with uniqueness checks Chromium itself skips.
- **SPA route changes** are recorded the way the upstream schema intends: a `navigation`
  asserted event attached to the step that triggered it (a standalone `navigate` step only when
  nothing recent triggered it).
- **Cross-origin `frame` paths**: each parent frame assigns document-order indices to its child
  frames by `postMessage`, so iframe steps carry index paths even across origins.
- **Scroll journeys** emit waypoints (~0.9 s apart) plus the settled endpoint, so replay can
  retrace long scrolls instead of easing straight to the end.
- **Hover on demand**: `Alt+Shift+H` records a hover on the element under the pointer (even
  DevTools records no automatic hovers — deliberate ones beat noise). `Alt+Shift+M` arms an
  auto-numbered marker.
- **Masking**: password fields always export empty; anything inside a `data-hve-mask` region
  exports empty; a popup toggle masks *all* typed text. `hve.typingMs` records how long a value
  took to type, so replay can match your typing duration.
- **Step editor**: the popup lists every captured step — delete background clicks or missteps
  before downloading.

The vendored bundle (`vendor/hve-vendor.js`, ~16 kB) is committed; users load unpacked with no
toolchain. `npm run vendor` (esbuild) rebuilds it; `bash package.sh` produces the
store-uploadable zip.

## v0.3 — the formerly "unresolvable" gestures (see the research addendum)

The schema's own `CustomStep {name, parameters}` is the sanctioned extension point, so v0.3
records three named custom steps the pipeline understands (a plain `@puppeteer/replay` runner
without a handler skips them — the trade is recorded in the pipeline's format contract):

- **`hve-wheel`** — coalesced wheel/zoom bursts over surfaces that consume the wheel without
  scrolling (canvas visuals), with the ctrl flag. Trackpad **pinch-zoom is included for free**:
  per MDN, trackpad zoom gestures fire wheel events with `ctrlKey` set. Ordinary wheel
  scrolling stays a `scroll` step, never double-recorded.
- **`hve-drag`** — both native HTML5 drag-and-drop (`dragstart`/`drop`) and JS/pointer drags
  (pointer-down → sustained movement → up, with timed waypoints), guarded against
  text-selection and scrollbar false positives, phantom click suppressed. Neither DevTools
  Recorder nor Playwright codegen records drags at all.
- **`hve-upload`** — a file input's chosen file *names* (never bytes); replay stages the files
  and performs the upload.

Also new: **multi-tab flows** (tabs opened from the session tab are armed automatically; their
steps carry the schema's `target` field bound to the tab's URL) and **per-key typing rhythm**
(`hve.keyTimes`, inter-key deltas **quantized to 20 ms** and capped — keystroke timing is a
known biometric, so raw intervals are never stored, and a popup toggle disables rhythm capture
entirely).

## v0.4 — disclosure, control, and resilience

- **On-page recording chip** in every armed tab (child tabs included): "● Recording — N steps ·
  *stays on this device — under your control*", with **Pause/Resume**, **Stop**, and note ✎ /
  marker ⚑ buttons right on it. You always know capture is live; the chip's own events are
  filtered from the recording, and since the extension never runs during the pipeline's filmed
  replay, it can never appear in footage.
- **Silent-capture protection**: a 30-second heartbeat pings every tracked tab; a dead capture
  script (e.g. after an extension update) is re-injected automatically, and the badge flips to
  `!` with a popup warning naming the tab either way — recording 30 steps into the void is no
  longer possible.
- **Pause/resume** — set something up mid-flow without recording junk steps.
- **First-run onboarding page**, **dark mode** everywhere, step-type icons in the popup's step
  list, click-to-rename markers, and a tracked-tab count in the status line.
- **Compliance artifacts**: [PRIVACY.md](PRIVACY.md) (the policy both stores ask for — local-only,
  no network code, verifiable) and [STORE.md](STORE.md) (the submission checklist with every
  dashboard answer pre-written). Version tags produce a GitHub **release** carrying the
  store-uploadable zip.

## Known limits (v0.4)

- True touchscreen pinch (two-finger touch on a touch display) is not captured; trackpad pinch
  is (it arrives as ctrl+wheel).
- Wheel replay is a synthetic event dispatch (untrusted) until `chrome-devtools-mcp` grows a
  wheel/gesture tool — CDP itself supports trusted wheels (`Input.dispatchMouseEvent
  type=mouseWheel`), the MCP just doesn't expose it yet.
- Key *hold* durations are not recorded — only quantized inter-key intervals.
- Store **upload** is the one human step left: `npx web-ext lint` passes with 0 errors, CI
  lints and packages the artifact on every push, and `package.sh` builds the uploadable zip —
  signing requires your store accounts.

## License

MIT

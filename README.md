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

## Permissions, honestly

- `<all_urls>` + content scripts in all frames — it is a recorder; it must see the page you
  record, including same-origin iframes. It stays dormant except during a recording, captures
  only in the tab you started, and nothing ever leaves the browser except the file you download.
- `tabs`, `webNavigation` — the recorded tab's navigations become `navigate` steps.
- `storage` (session) — the in-progress step list survives the service worker suspending.

## Testing

Open `test/harness.html` (over `file://` is fine for the self-test; serve it locally to record
against it), run the **selector self-test**, then record the numbered actions and validate the
export with `replay_flow.py plan` — the password field must export with an empty value, the
double-click must appear once, and the panel scroll must target the panel, not the page.

## Known limits (v0.1)

- The selector engine is deliberately simpler than DevTools' — aria-first with CSS/xpath/text
  fallbacks. The pipeline tolerates this by design: a selector that no longer resolves aborts
  the take with a named finding rather than guessing.
- `frame` index paths are computed only through same-origin ancestry; cross-origin frames rely
  on selectors alone (the replayer's accessibility snapshot pierces frames).
- SPA route changes without a document navigation are not recorded as `navigate` steps.
- Shadow-DOM targets fall back to a `pierce/` CSS guess.
- Drag, file upload, and hover-only interactions are not captured (the pipeline does not replay
  them either).

## License

MIT

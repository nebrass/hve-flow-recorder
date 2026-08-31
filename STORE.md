# Store submission checklist — copy-paste answers

The zip: `bash package.sh` → `web-ext-artifacts/hve-flow-recorder-<version>.zip` (also attached
to every GitHub release and built by CI on every push). Same file for Chrome, Edge, and AMO.

**Manifest field limits (Chrome rejects the upload otherwise):** `description` ≤ 132
characters, `name` ≤ 75. Keep the manifest description short; the long marketing copy goes in
each store's *listing* description field, not the manifest.

## Dashboards

- **Chrome**: https://chrome.google.com/webstore/devconsole — one-time $5, Google account with
  2-step verification. Since v0.5 there are no install-time host permissions (optional, granted
  at first Start), which avoids the broad-host-permission review delay.
- **Edge**: https://partner.microsoft.com/dashboard/microsoftedge — free; sign in with the
  personal GitHub account. Fill Availability → Properties → Privacy → Listings → notes.
- **Firefox (AMO)**: https://addons.mozilla.org/developers/ — free; signing makes installs
  survive restarts. `npx web-ext lint` already passes with 0 errors.

## Privacy-form answers (identical on every store)

**Single purpose**
> Records a user-initiated browsing flow (clicks, typing, scrolls, navigations) with timing in
> the tab the user starts, and downloads it as DevTools-Recorder-compatible JSON for replay by
> the hve-video-director capture pipeline. Nothing is collected or transmitted; the only output
> is the file the user downloads.

**Permission justifications**
- Host permission `<all_urls>` (**optional_host_permissions** — no host access at install): a
  recorder must observe interactions on whatever site the user chooses to record, including
  same-origin iframes, so the site cannot be predeclared. Access is requested at runtime, inside
  the user's Start-recording gesture, via the browser's own consent prompt; capture scripts are
  registered only for the duration of a recording session and unregistered at Stop — outside a
  session the extension injects nothing on any page. Capture happens only in the started tab
  (and tabs that flow opens, each showing a visible on-page recording indicator).
- `tabs`: identifies the recorded tab, its URL for navigate steps, and tabs the recorded flow
  itself opens (multi-tab flows).
- `webNavigation`: records page navigations and SPA route changes as steps.
- `storage`: the in-progress step list lives in session storage so a suspended service worker
  loses nothing; cleared when the browser closes.
- `scripting`: places the capture files on pages only for the duration of a recording session
  (registered at Start, unregistered at Stop — there are no manifest content scripts), and
  re-injects them if they go silent mid-recording so steps are not lost quietly. Only the
  extension's own packaged files are ever injected.
- `alarms`: the 30-second heartbeat that detects the silent-capture situation above.

**Remote code**: No. All code is packaged; the two vendored MIT libraries are bundled at build
time. No CDN scripts, no eval.

**Data usage (Chrome's collection categories)**: tick exactly **User activity** (clicks,
scrolls, key presses — the single purpose), **Web history** (recorded tabs' URLs/times become
navigate steps), and **Website content** (selectors and typed values enter the export). Leave
Authentication information unticked — password fields export empty by design — along with PII,
health, financial, communications, and location. Then check all three certifications; each is
true: nothing is sold or transferred (no network code — the data exists only as the file the
user downloads for themselves), use matches the single purpose, nothing touches
creditworthiness. Declaring the categories a recorder obviously records is what keeps the
disclosure consistent under manual review; PRIVACY.md carries the local-only explanation.

**Privacy policy URL**: https://github.com/nebrass/hve-flow-recorder/blob/main/PRIVACY.md

## Listing assets

- Icon 128 px: packaged (`icons/icon128.png`).
- Screenshots (1280×800, 24-bit no-alpha, ready to upload): `store-assets/01-recording-chip.png`,
  `02-popup-controls.png`, `03-step-editor.png`, `04-onboarding.png`. Regenerate after UI
  changes: render each `store-assets/shot-*.html` (and `onboarding.html`) with
  `chrome-headless-shell --headless --hide-scrollbars --allow-file-access-from-files
  --window-size=1280,800 --screenshot=<out>.png <file-url>` — the shot pages drive the real
  popup/chip code against a stubbed runtime.
- Category: Developer Tools. Support URL: the GitHub repo.

## Certification / reviewer test notes (Edge asks explicitly; helps Chrome too)

> 1. Load any https page. Click the toolbar icon → "Start recording this tab".
> 2. **The browser shows its site-access consent prompt (first Start only) — choose Allow.**
>    Recording deliberately cannot begin without it; denying shows an explanatory message and
>    nothing is injected. No host access exists at install time.
> 3. A chip appears bottom-right: "Recording — N steps · stays on this device — under your
>    control", with Pause and Stop.
> 4. Click around, type into a field, scroll. The count rises. Type into a password field.
> 5. Stop (chip or popup) → name it → Download JSON.
> 6. Verify: the JSON lists the steps with an `hve.t` timestamp each; the password `change`
>    step has `"value": ""`; no network requests are made at any point (network panel stays
>    empty); after Stop, no extension script remains on any page (inspect any tab's sources).

## Per-release routine

1. Bump `version` in `manifest.json` and `package.json`.
2. Commit, tag `v<version>`, push with tags — CI lints, packages, and attaches the zip to a
   GitHub release.
3. Upload the same zip to each dashboard; paste the answers above where asked.

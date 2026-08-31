# Privacy Policy — HVE Flow Recorder

*Effective 2026-08-31. Applies to every version of the HVE Flow Recorder browser extension.*

## The one-sentence version

Everything stays on your device: the extension records only when you press Start, keeps the
steps in your browser's session storage, and its only output is the JSON file **you** download —
it contains **no network code** and transmits nothing, to anyone, ever.

## What is recorded, and when

- Recording happens **only** after you explicitly start it, **only** in the tab you started it
  in (plus tabs that flow itself opens, which display the same on-page indicator), and stops
  when you press Stop.
- While recording, every armed tab shows a visible chip — "Recording — N steps · stays on this
  device — under your control" — with Pause and Stop controls on it. You are the person being
  recorded, and the indicator exists so you always know it.
- Recorded data: the interaction steps (clicks, typing, scrolls, key presses, navigations,
  drags, wheel gestures, chosen file *names*), element selectors, page URLs of the recorded
  tabs, viewport size, and per-step timing.

## What is deliberately NOT recorded

- **Passwords and secret fields**: inputs of type password (or password autocomplete) always
  export with an **empty value**. Regions marked `data-hve-mask` export empty values too, and a
  popup toggle masks *all* typed text.
- **File contents**: an upload step records the chosen file's *name* only, never its bytes.
- **Raw keystroke timing**: typing rhythm is stored as inter-key intervals quantized to 20 ms
  and capped (raw keystroke timing is an identifying biometric), and rhythm capture can be
  disabled entirely in the popup.
- **Untrusted events**: only real user input is recorded — a web page cannot inject synthetic
  events into your recording.

## Where the data lives

- In-progress steps live in the browser's **session storage**, which the browser clears when it
  closes. Nothing is written anywhere else until you press **Download**, which saves a JSON
  file to a location you choose. Deleting that file deletes the recording.
- The extension performs **no network requests**: no analytics, no telemetry, no error
  reporting, no update pings of its own. This is verifiable — the source is public and the
  packaged code contains no fetch/XHR/beacon calls and no remote code.

## Permissions, and why each exists

| Permission | Why |
|---|---|
| Host access (`<all_urls>`, **optional — requested at first use**) | A recorder must observe interactions on whatever site you choose to record, including same-origin iframes. Nothing is requested at install: the browser asks for this the first time you press Start (you must choose **Allow** for recording to work), the grant persists until you revoke it in the browser's extension settings, and capture code is placed on pages **only while a recording session runs** — outside a session the extension injects nothing anywhere. |
| `tabs` | Identify the recorded tab, its URL for navigation steps, and tabs the recorded flow opens. |
| `webNavigation` | Record page navigations and single-page-app route changes as steps. |
| `storage` | Keep the in-progress step list in session storage so a suspended service worker loses nothing. |
| `scripting` | Places the capture files on pages only for the duration of a recording session (registered when you press Start, unregistered at Stop — nothing is declared in the manifest), and re-injects them if they go silent mid-recording so steps are not silently lost. Only the extension's own packaged files are ever injected. |
| `alarms` | The 30-second heartbeat that detects the situation above. |

## Third parties

There are none. No data is shared, sold, or transmitted — there is no server. The two bundled
open-source libraries (dom-accessibility-api, @medv/finder; both MIT) run locally and make no
network calls.

## Your recordings and other people

A recording of a shared system (a dashboard, a tenant) may show other people's data on screen
and in selectors. That file is yours and stays local; review it before sharing it anywhere, the
same way you would review a screenshot.

## Changes and contact

Changes to this policy are made in this file, in the open, with the repository's history as the
record. Questions and reports: https://github.com/nebrass/hve-flow-recorder/issues

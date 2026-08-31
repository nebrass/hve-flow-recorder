// Session owner. Content scripts send raw capture messages; this worker
// assembles them into DevTools-Recorder-compatible steps (plus the `hve`
// timing namespace) and serves the popup. All state lives in
// storage.session because an MV3 worker can be suspended mid-recording.

// No shim import here: a Chrome service worker and a Firefox event page load
// this file differently, and one namespace line needs no ceremony.
const api = globalThis.browser ?? globalThis.chrome;

const EMPTY = {
  recording: false,
  tabId: null,
  trackedTabs: [],   // session tab + tabs it opened (multi-target flows)
  targets: {},       // tabId → that tab's current URL (steps' `target` value)
  startEpoch: 0,
  startUrl: "",
  title: "",
  steps: [],
  pendingAnnotation: null,
  maskTyped: false,
  rhythmOff: false,
  markerCount: 0,
  paused: false,
  warning: "",
};

const CONTENT_FILES = ["vendor/hve-vendor.js", "shim.js", "selectors.js", "content.js"];

// v0.5 consent model: no host access at install. The popup requests
// <all_urls> inside the Start click (a user gesture — required for the
// browser's grant prompt), and the capture files exist on pages only while a
// session runs: registered here at Start, unregistered at Stop.
function hasSiteAccess() {
  return api.permissions.contains({ origins: ["<all_urls>"] });
}

async function registerCapture(tabId) {
  await api.scripting.registerContentScripts([{
    id: "hve-capture",
    js: CONTENT_FILES,
    matches: ["<all_urls>"],
    allFrames: true,
    runAt: "document_idle",
    persistAcrossSessions: false,
  }]);
  // Registered scripts do not retro-inject into already-loaded pages; the
  // session tab needs the files now.
  await api.scripting.executeScript(
    { target: { tabId, allFrames: true }, files: CONTENT_FILES });
}

async function unregisterCapture() {
  try {
    await api.scripting.unregisterContentScripts({ ids: ["hve-capture"] });
  } catch { /* nothing registered */ }
}

function armOptions(session) {
  return {
    kind: "hve-arm",
    startEpoch: session.startEpoch,
    maskTyped: session.maskTyped,
    rhythmOff: session.rhythmOff,
    count: session.steps.length,
  };
}

async function pushCount(session) {
  for (const tabId of session.trackedTabs) {
    try {
      await api.tabs.sendMessage(tabId,
        { kind: "hve-count", n: session.steps.length, paused: session.paused },
        { frameId: 0 });
    } catch { /* tab busy or navigating; the next step syncs it */ }
  }
}

async function getState() {
  const stored = await api.storage.session.get("session");
  return stored.session || { ...EMPTY };
}

async function setState(session) {
  await api.storage.session.set({ session });
}

// Every state mutation runs through one promise chain: a step message and a
// soft-navigation event can otherwise interleave their read-modify-write on
// storage.session and silently drop a step.
let mutationChain = Promise.resolve();
function locked(fn) {
  const run = mutationChain.then(fn, fn);
  mutationChain = run.then(() => undefined, () => undefined);
  return run;
}

function setBadge(mode) {
  const text = { rec: "REC", paused: "II", warn: "!" }[mode] || "";
  api.action.setBadgeText({ text });
  const color = { rec: "#c0392b", paused: "#f1c40f", warn: "#e67e22" }[mode];
  if (color) api.action.setBadgeBackgroundColor({ color });
}

function schemaStep(raw, annotation, targetUrl) {
  const step = { type: raw.type };
  if (raw.type === "customStep") {
    step.name = raw.name;
    step.parameters = raw.parameters;
  } else if (raw.selectors) {
    step.selectors = raw.selectors;
  }
  if (targetUrl) step.target = targetUrl; // omitted = "main" per the schema
  if (raw.frame) step.frame = raw.frame;
  for (const field of ["value", "key", "url", "x", "y", "offsetX", "offsetY"]) {
    if (raw[field] !== undefined) step[field] = raw[field];
  }
  const hve = { t: Math.round(raw.hveT) };
  if (raw.note) hve.note = raw.note;
  if (raw.typingMs) hve.typingMs = Math.round(raw.typingMs);
  if (raw.keyTimes && raw.keyTimes.length) hve.keyTimes = raw.keyTimes;
  if (annotation) {
    if (annotation.marker) hve.marker = annotation.marker;
    if (annotation.note) hve.note = hve.note
      ? `${hve.note}; ${annotation.note}` : annotation.note;
  }
  step.hve = hve;
  return step;
}

function sameSelectors(a, b) {
  const of = (step) => step
    && (step.selectors || (step.parameters && step.parameters.selectors));
  return JSON.stringify(of(a)) === JSON.stringify(of(b));
}

// A double-click reaches us as click, click, doubleClick on the same target;
// the recorder convention keeps only the doubleClick.
function mergeDoubleClick(steps, incoming) {
  if (incoming.type !== "doubleClick") return steps;
  let trimmed = steps;
  for (let i = 0; i < 2; i += 1) {
    const last = trimmed[trimmed.length - 1];
    if (last && last.type === "click" && sameSelectors(last, incoming)
        && incoming.hve.t - last.hve.t < 1200) {
      trimmed = trimmed.slice(0, -1);
    }
  }
  return trimmed;
}

async function beginSession(tabId) {
  if (!(await hasSiteAccess())) {
    throw new Error("no-site-access");
  }
  await registerCapture(tabId);
  const described = await api.tabs.sendMessage(tabId, { kind: "hve-describe" });
  const startEpoch = Date.now();
  const steps = [
    {
      type: "setViewport",
      width: described.width,
      height: described.height,
      deviceScaleFactor: described.deviceScaleFactor,
      isMobile: false,
      hasTouch: false,
      isLandscape: described.width >= described.height,
      hve: { t: 0 },
    },
    {
      type: "navigate",
      url: described.url,
      assertedEvents: [{ type: "navigation", url: described.url }],
      hve: { t: 0 },
    },
  ];
  await setState({
    ...EMPTY,
    recording: true,
    tabId,
    trackedTabs: [tabId],
    targets: { [String(tabId)]: described.url },
    startEpoch,
    startUrl: described.url,
    steps,
  });
  const session = await getState();
  await api.tabs.sendMessage(tabId, armOptions(session));
  api.alarms.create("hve-heartbeat", { periodInMinutes: 0.5 });
  setBadge("rec");
}

async function stopSession() {
  const session = await getState();
  for (const tabId of session.trackedTabs) {
    try {
      // The disarm reply carries any still-pending typed value: a
      // fire-and-forget flush loses the race against the session closing.
      const replies = await api.tabs.sendMessage(tabId, { kind: "hve-disarm" });
      const pending = replies && replies.pending;
      if (pending) {
        const targetUrl = tabId === session.tabId
          ? null : session.targets[String(tabId)];
        session.steps = [...session.steps,
                         schemaStep(pending, null, targetUrl)];
      }
    } catch { /* tab may be gone; the steps survive */ }
  }
  session.recording = false;
  session.paused = false;
  await setState(session);
  await unregisterCapture();
  api.alarms.clear("hve-heartbeat");
  setBadge("");
}

// Dormancy is silent data loss: an extension reload leaves already-open pages
// with dead content scripts. Every 30s, ping each tracked tab; on silence,
// re-inject the capture files (they self-arm through hve-status) and surface
// a warning until a full round answers.
async function heartbeat() {
  const session = await getState();
  if (!session.recording) return;
  let failures = [];
  for (const tabId of session.trackedTabs) {
    let alive = false;
    try {
      const reply = await api.tabs.sendMessage(
        tabId, { kind: "hve-ping" }, { frameId: 0 });
      alive = Boolean(reply && reply.alive);
    } catch { /* no listener — dead script or unreachable page */ }
    if (alive) continue;
    try {
      await api.scripting.executeScript(
        { target: { tabId, allFrames: true }, files: CONTENT_FILES });
      failures.push(`tab ${tabId}: capture re-injected after going silent`);
    } catch {
      failures.push(`tab ${tabId}: unreachable — steps there are not being captured`);
    }
  }
  const fresh = await getState();
  fresh.warning = failures.join("; ");
  await setState(fresh);
  setBadge(failures.length ? "warn" : (fresh.paused ? "paused" : "rec"));
}

// An SPA route change is not a page load; upstream represents it as a
// navigation assertedEvent on the step that triggered it (see
// docs/research.md — @puppeteer/replay schema). Only a change with no
// recent trigger becomes a standalone navigate step.
function recordSoftNavigation(url) {
  return locked(() => recordSoftNavigationLocked(url));
}

async function recordSoftNavigationLocked(url) {
  const session = await getState();
  if (!session.recording) return;
  const t = Date.now() - session.startEpoch;
  const steps = [...session.steps];
  const last = steps[steps.length - 1];
  if (last && last.type !== "navigate" && t - last.hve.t < 2500) {
    const events = (last.assertedEvents || [])
      .filter((event) => event.url !== url);
    last.assertedEvents = [...events, { type: "navigation", url }];
  } else {
    steps.push({
      type: "navigate",
      url,
      assertedEvents: [{ type: "navigation", url }],
      hve: { t: Math.round(t) },
    });
  }
  session.steps = steps;
  await setState(session);
}

api.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || !message.kind) return false;

  locked(async () => {
    const session = await getState();

    if (message.kind === "hve-step") {
      const mine = sender.tab && session.trackedTabs.includes(sender.tab.id);
      if (!session.recording || !mine) {
        sendResponse({ ok: false });
        return;
      }
      const targetUrl = sender.tab.id === session.tabId
        ? null : (sender.tab.url || session.targets[String(sender.tab.id)]);
      const step = schemaStep(message.step, session.pendingAnnotation, targetUrl);
      session.pendingAnnotation = null;
      session.steps = [...mergeDoubleClick(session.steps, step), step];
      await setState(session);
      sendResponse({ ok: true });
      pushCount(session);
      return;
    }

    if (message.kind === "hve-pause" || message.kind === "hve-resume") {
      session.paused = message.kind === "hve-pause";
      await setState(session);
      for (const tabId of session.trackedTabs) {
        try {
          await api.tabs.sendMessage(tabId,
            session.paused ? { kind: "hve-pause" } : armOptions(session));
        } catch { /* the page picks state up from hve-status on load */ }
      }
      setBadge(session.paused ? "paused" : "rec");
      sendResponse({ ok: true, paused: session.paused });
      return;
    }

    if (message.kind === "hve-rename-marker") {
      const steps = session.steps.map((step, index) =>
        index === message.index && step.hve
          ? { ...step, hve: { ...step.hve, marker: String(message.marker) } }
          : step);
      session.steps = steps;
      await setState(session);
      sendResponse({ ok: true });
      return;
    }

    if (message.kind === "hve-status") {
      const mine = sender.tab && session.trackedTabs.includes(sender.tab.id);
      sendResponse({
        recording: Boolean(session.recording && !session.paused && mine),
        startEpoch: session.startEpoch,
        maskTyped: session.maskTyped,
        rhythmOff: session.rhythmOff,
        count: session.steps.length,
      });
      return;
    }

    if (message.kind === "hve-steps") {
      sendResponse({
        steps: session.steps.map((step, index) => {
          const selectors = step.selectors
            || (step.parameters && step.parameters.selectors);
          return {
            index,
            type: step.type === "customStep" ? step.name : step.type,
            t: step.hve ? step.hve.t : 0,
            label: step.url
              || (selectors && String(selectors[0][0]).slice(0, 60))
              || step.key || "",
            note: (step.hve && step.hve.note) || "",
            marker: (step.hve && step.hve.marker) || "",
          };
        }),
      });
      return;
    }

    if (message.kind === "hve-delete") {
      session.steps = session.steps
        .filter((_step, index) => index !== message.index);
      await setState(session);
      sendResponse({ ok: true });
      return;
    }

    if (message.kind === "hve-set-mask") {
      session.maskTyped = Boolean(message.maskTyped);
      await setState(session);
      for (const tabId of session.recording ? session.trackedTabs : []) {
        try {
          await api.tabs.sendMessage(tabId,
            { kind: "hve-mask", maskTyped: session.maskTyped });
        } catch { /* next page load picks it up from hve-status */ }
      }
      sendResponse({ ok: true, maskTyped: session.maskTyped });
      return;
    }

    if (message.kind === "hve-set-rhythm") {
      session.rhythmOff = Boolean(message.rhythmOff);
      await setState(session);
      for (const tabId of session.recording ? session.trackedTabs : []) {
        try {
          await api.tabs.sendMessage(tabId,
            { kind: "hve-rhythm", rhythmOff: session.rhythmOff });
        } catch { /* next page load picks it up from hve-status */ }
      }
      sendResponse({ ok: true, rhythmOff: session.rhythmOff });
      return;
    }

    if (message.kind === "hve-state") {
      sendResponse({
        recording: session.recording,
        paused: session.paused,
        warning: session.warning,
        stepCount: session.steps.length,
        tabCount: session.trackedTabs.length,
        tabId: session.tabId,
        title: session.title,
      });
      return;
    }

    if (message.kind === "hve-start") {
      try {
        await beginSession(message.tabId);
        sendResponse({ ok: true });
      } catch (error) {
        sendResponse({
          ok: false,
          reason: String(error && error.message).includes("no-site-access")
            ? "no-site-access" : "unreachable",
        });
      }
      return;
    }

    if (message.kind === "hve-stop") {
      await stopSession();
      sendResponse({ ok: true });
      return;
    }

    if (message.kind === "hve-annotate") {
      session.pendingAnnotation = {
        marker: message.marker || undefined,
        note: message.note || undefined,
      };
      if (message.title !== undefined) session.title = message.title;
      await setState(session);
      sendResponse({ ok: true });
      return;
    }

    if (message.kind === "hve-export") {
      // The popup owns the actual file save (a blob download works in every
      // browser; downloads.download with a data: URL does not). Steps are
      // stable-sorted by recorded time on the way out: debounced scrolls and
      // deferred change flushes can arrive out of order, and the export is
      // the one place chronology can be restored for every capture path.
      const ordered = session.steps
        .map((step, index) => ({ step, index }))
        .sort((a, b) => (a.step.hve.t - b.step.hve.t) || (a.index - b.index))
        .map((entry) => entry.step);
      sendResponse({
        title: session.title || message.slug || "recorded-flow",
        steps: ordered,
      });
      return;
    }

    sendResponse({ ok: false });
  });

  return true; // async sendResponse
});

api.webNavigation.onCommitted.addListener((details) => locked(async () => {
  if (details.frameId !== 0) return;
  const session = await getState();
  if (!session.recording || !session.trackedTabs.includes(details.tabId)) return;
  const t = Date.now() - session.startEpoch;
  const key = String(details.tabId);
  if (details.tabId !== session.tabId) {
    // A child tab: its first document is the click's side effect (already an
    // assertedEvent there); later full navigations become navigate steps
    // addressed to that tab's previous URL.
    const previous = session.targets[key];
    if (previous && previous !== details.url) {
      session.steps = [...session.steps, {
        type: "navigate",
        url: details.url,
        target: previous,
        assertedEvents: [{ type: "navigation", url: details.url }],
        hve: { t: Math.round(t) },
      }];
    }
    session.targets = { ...session.targets, [key]: details.url };
    await setState(session);
    return;
  }
  session.targets = { ...session.targets, [key]: details.url };
  // The initial navigate is synthesized at start; skip its immediate echo.
  if (t < 500 && details.url === session.startUrl) {
    await setState(session);
    return;
  }
  session.steps = [...session.steps, {
    type: "navigate",
    url: details.url,
    assertedEvents: [{ type: "navigation", url: details.url }],
    hve: { t: Math.round(t) },
  }];
  await setState(session);
}));

api.tabs.onCreated.addListener((tab) => locked(async () => {
  const session = await getState();
  if (!session.recording || tab.openerTabId === undefined) return;
  if (!session.trackedTabs.includes(tab.openerTabId)
      || session.trackedTabs.includes(tab.id)) return;
  session.trackedTabs = [...session.trackedTabs, tab.id];
  session.targets = { ...session.targets,
    [String(tab.id)]: tab.pendingUrl || tab.url || "" };
  await setState(session);
  // Its content script arms itself through hve-status once the page loads.
}));

api.tabs.onRemoved.addListener((tabId) => locked(async () => {
  const session = await getState();
  if (!session.trackedTabs.includes(tabId)) return;
  session.trackedTabs = session.trackedTabs.filter((id) => id !== tabId);
  await setState(session);
}));

api.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === "hve-heartbeat") locked(heartbeat);
});

api.runtime.onInstalled.addListener((details) => {
  if (details.reason === "install") {
    api.tabs.create({ url: api.runtime.getURL("onboarding.html") });
  }
});

// Revoking site access mid-session (browser settings) halts capture on any
// page loaded afterwards; say so instead of recording into the void.
if (api.permissions && api.permissions.onRemoved) {
  api.permissions.onRemoved.addListener((removed) => locked(async () => {
    if (!removed.origins || !removed.origins.length) return;
    const session = await getState();
    if (!session.recording) return;
    session.warning = "Site access was revoked in browser settings — pages "
      + "loaded from now on cannot be captured. Stop, re-grant on the next "
      + "Start, and retake.";
    await setState(session);
    setBadge("warn");
  }));
}

// Crash hygiene: a worker restart with no live session must not leave the
// capture files registered browser-wide.
locked(async () => {
  const session = await getState();
  if (!session.recording) await unregisterCapture();
});

api.webNavigation.onHistoryStateUpdated.addListener((details) => {
  if (details.frameId === 0) recordSoftNavigation(details.url);
});
api.webNavigation.onReferenceFragmentUpdated.addListener((details) => {
  if (details.frameId === 0) recordSoftNavigation(details.url);
});

api.commands.onCommand.addListener((command) => locked(async () => {
  const session = await getState();
  if (!session.recording || session.tabId === null) return;
  if (command === "record-hover") {
    // Hover lands in whichever tracked tab is focused.
    const [active] = await api.tabs.query({ active: true, currentWindow: true });
    const tabId = active && session.trackedTabs.includes(active.id)
      ? active.id : session.tabId;
    try {
      await api.tabs.sendMessage(tabId, { kind: "hve-hover" });
    } catch { /* page not reachable; nothing to record */ }
  } else if (command === "add-marker") {
    session.markerCount += 1;
    session.pendingAnnotation = {
      ...(session.pendingAnnotation || {}),
      marker: `marker-${session.markerCount}`,
    };
    await setState(session);
  }
}));

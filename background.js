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
  startEpoch: 0,
  startUrl: "",
  title: "",
  steps: [],
  pendingAnnotation: null,
};

async function getState() {
  const stored = await api.storage.session.get("session");
  return stored.session || { ...EMPTY };
}

async function setState(session) {
  await api.storage.session.set({ session });
}

function setBadge(on) {
  api.action.setBadgeText({ text: on ? "REC" : "" });
  if (on) api.action.setBadgeBackgroundColor({ color: "#c0392b" });
}

function schemaStep(raw, annotation) {
  const step = { type: raw.type };
  if (raw.selectors) {
    step.target = "main";
    step.selectors = raw.selectors;
  }
  if (raw.frame) step.frame = raw.frame;
  for (const field of ["value", "key", "url", "x", "y", "offsetX", "offsetY"]) {
    if (raw[field] !== undefined) step[field] = raw[field];
  }
  const hve = { t: Math.round(raw.hveT) };
  if (raw.note) hve.note = raw.note;
  if (annotation) {
    if (annotation.marker) hve.marker = annotation.marker;
    if (annotation.note) hve.note = hve.note
      ? `${hve.note}; ${annotation.note}` : annotation.note;
  }
  step.hve = hve;
  return step;
}

function sameSelectors(a, b) {
  return JSON.stringify(a && a.selectors) === JSON.stringify(b && b.selectors);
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
    startEpoch,
    startUrl: described.url,
    steps,
  });
  await api.tabs.sendMessage(tabId, { kind: "hve-arm", startEpoch });
  setBadge(true);
}

async function stopSession() {
  const session = await getState();
  if (session.tabId !== null) {
    try {
      await api.tabs.sendMessage(session.tabId, { kind: "hve-disarm" });
    } catch { /* tab may be gone; the steps survive */ }
  }
  session.recording = false;
  await setState(session);
  setBadge(false);
}

api.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || !message.kind) return false;

  (async () => {
    const session = await getState();

    if (message.kind === "hve-step") {
      if (!session.recording || !sender.tab || sender.tab.id !== session.tabId) {
        sendResponse({ ok: false });
        return;
      }
      const step = schemaStep(message.step, session.pendingAnnotation);
      session.pendingAnnotation = null;
      session.steps = [...mergeDoubleClick(session.steps, step), step];
      await setState(session);
      sendResponse({ ok: true });
      return;
    }

    if (message.kind === "hve-status") {
      const mine = sender.tab && sender.tab.id === session.tabId;
      sendResponse({
        recording: Boolean(session.recording && mine),
        startEpoch: session.startEpoch,
      });
      return;
    }

    if (message.kind === "hve-state") {
      sendResponse({
        recording: session.recording,
        stepCount: session.steps.length,
        tabId: session.tabId,
        title: session.title,
      });
      return;
    }

    if (message.kind === "hve-start") {
      await beginSession(message.tabId);
      sendResponse({ ok: true });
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
  })();

  return true; // async sendResponse
});

api.webNavigation.onCommitted.addListener(async (details) => {
  if (details.frameId !== 0) return;
  const session = await getState();
  if (!session.recording || details.tabId !== session.tabId) return;
  const t = Date.now() - session.startEpoch;
  // The initial navigate is synthesized at start; skip its immediate echo.
  if (t < 500 && details.url === session.startUrl) return;
  session.steps = [...session.steps, {
    type: "navigate",
    url: details.url,
    assertedEvents: [{ type: "navigation", url: details.url }],
    hve: { t: Math.round(t) },
  }];
  await setState(session);
});

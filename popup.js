// Popup: session controls + the file save. The save lives here on purpose —
// a real document can blob-download in every browser, a worker cannot.

const el = (id) => document.getElementById(id);

function send(message) {
  return new Promise((resolve) => {
    ext.runtime.sendMessage(message, (reply) => {
      void ext.runtime.lastError; // popup may outrun the worker; reply is null then
      resolve(reply);
    });
  });
}

const STEP_ICONS = {
  click: "🖱", doubleClick: "🖱", change: "⌨", keyDown: "⌨", keyUp: "⌨",
  scroll: "📜", navigate: "🔗", hover: "👆", setViewport: "🖥",
  "hve-wheel": "🔍", "hve-drag": "✋", "hve-upload": "📎",
};

function markerChip(step) {
  const mark = document.createElement("span");
  mark.className = "mark";
  mark.textContent = `#${step.marker}`;
  mark.title = "Click to rename this marker";
  mark.addEventListener("click", () => {
    const input = document.createElement("input");
    input.value = step.marker;
    mark.textContent = "";
    mark.appendChild(input);
    input.focus();
    const commit = async () => {
      const value = input.value.trim();
      if (value && value !== step.marker) {
        await send({ kind: "hve-rename-marker", index: step.index, marker: value });
      }
      await refresh();
    };
    input.addEventListener("blur", commit);
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter") input.blur();
    });
  });
  return mark;
}

function renderSteps(steps) {
  el("stepsSummary").textContent = `Steps (${steps.length}) — delete or rename before download`;
  const list = el("stepsList");
  list.textContent = "";
  for (const step of steps) {
    const item = document.createElement("li");
    const icon = document.createElement("span");
    icon.className = "icon";
    icon.textContent = STEP_ICONS[step.type] || "•";
    item.appendChild(icon);
    const label = document.createElement("span");
    label.className = "label";
    label.textContent = `${(step.t / 1000).toFixed(1)}s ${step.type}`
      + (step.label ? ` — ${step.label}` : "")
      + (step.note ? ` (${step.note})` : "");
    item.appendChild(label);
    if (step.marker) item.appendChild(markerChip(step));
    const remove = document.createElement("button");
    remove.textContent = "×";
    remove.title = "Delete this step";
    remove.setAttribute("aria-label", `Delete step: ${step.type}`);
    remove.addEventListener("click", async () => {
      await send({ kind: "hve-delete", index: step.index });
      await refresh();
    });
    item.appendChild(remove);
    list.appendChild(item);
  }
}

async function refresh() {
  const state = (await send({ kind: "hve-state" })) || { recording: false, stepCount: 0 };
  el("dot").classList.toggle("rec", state.recording && !state.paused);
  el("dot").classList.toggle("paused", Boolean(state.recording && state.paused));
  const tabs = state.tabCount > 1 ? ` · ${state.tabCount} tabs` : "";
  el("status").textContent = state.recording
    ? `${state.paused ? "Paused" : "Recording"} — ${state.stepCount} step${state.stepCount === 1 ? "" : "s"}${tabs}`
    : (state.stepCount ? `Stopped — ${state.stepCount} steps captured` : "Idle");
  el("warning").hidden = !state.warning;
  el("warning").textContent = state.warning || "";
  el("start").hidden = state.recording;
  el("pause").hidden = !state.recording;
  el("pause").textContent = state.paused ? "Resume" : "Pause";
  el("stop").hidden = !state.recording;
  el("annotate").hidden = !state.recording;
  el("save").hidden = state.stepCount === 0;
  el("stepsBox").hidden = state.stepCount === 0;
  if (state.stepCount > 0) {
    const listing = await send({ kind: "hve-steps" });
    if (listing && listing.steps) renderSteps(listing.steps);
  }
}

el("pause").addEventListener("click", async () => {
  const state = (await send({ kind: "hve-state" })) || {};
  await send({ kind: state.paused ? "hve-resume" : "hve-pause" });
  await refresh();
});

el("mask").addEventListener("change", async (event) => {
  await send({ kind: "hve-set-mask", maskTyped: event.target.checked });
});

el("rhythm").addEventListener("change", async (event) => {
  await send({ kind: "hve-set-rhythm", rhythmOff: event.target.checked });
});

el("start").addEventListener("click", async () => {
  const [tab] = await ext.tabs.query({ active: true, currentWindow: true });
  if (!tab || !/^https?:/.test(tab.url || "")) {
    el("status").textContent = "Open a regular web page first.";
    return;
  }
  // Consent moment: site access is requested here, inside the click gesture
  // (the browser refuses the prompt outside one). One-time — the grant
  // persists until revoked in browser settings.
  let granted = false;
  try {
    granted = await ext.permissions.request({ origins: ["<all_urls>"] });
  } catch {
    granted = false;
  }
  if (!granted) {
    el("status").textContent =
      "Recording needs site access — click Start again and choose Allow.";
    return;
  }
  const reply = await send({ kind: "hve-start", tabId: tab.id });
  if (!reply || !reply.ok) {
    el("status").textContent = reply && reply.reason === "no-site-access"
      ? "Recording needs site access — click Start again and choose Allow."
      : "Could not reach the page — reload it once and retry.";
    return;
  }
  await refresh();
});

el("stop").addEventListener("click", async () => {
  await send({ kind: "hve-stop" });
  await refresh();
});

el("attach").addEventListener("click", async () => {
  const marker = el("marker").value.trim();
  const note = el("note").value.trim();
  if (!marker && !note) return;
  await send({ kind: "hve-annotate", marker, note });
  el("marker").value = "";
  el("note").value = "";
  el("status").textContent = "Annotation armed for the next action.";
});

el("download").addEventListener("click", async () => {
  const slug = (el("slug").value.trim() || "recorded-flow")
    .toLowerCase().replace(/[^a-z0-9._-]+/g, "-");
  const flow = await send({ kind: "hve-export", slug });
  if (!flow || !flow.steps || !flow.steps.length) return;
  const blob = new Blob(
    [JSON.stringify({ title: flow.title, steps: flow.steps }, null, 2)],
    { type: "application/json" },
  );
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `${slug}.json`;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
});

refresh();
setInterval(refresh, 1000);

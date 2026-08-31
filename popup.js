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

async function refresh() {
  const state = (await send({ kind: "hve-state" })) || { recording: false, stepCount: 0 };
  el("dot").classList.toggle("rec", state.recording);
  el("status").textContent = state.recording
    ? `Recording — ${state.stepCount} step${state.stepCount === 1 ? "" : "s"}`
    : (state.stepCount ? `Stopped — ${state.stepCount} steps captured` : "Idle");
  el("start").hidden = state.recording;
  el("stop").hidden = !state.recording;
  el("annotate").hidden = !state.recording;
  el("save").hidden = state.stepCount === 0;
}

el("start").addEventListener("click", async () => {
  const [tab] = await ext.tabs.query({ active: true, currentWindow: true });
  if (!tab || !/^https?:/.test(tab.url || "")) {
    el("status").textContent = "Open a regular web page first.";
    return;
  }
  const reply = await send({ kind: "hve-start", tabId: tab.id });
  if (!reply || !reply.ok) {
    el("status").textContent = "Could not reach the page — reload it once and retry.";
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

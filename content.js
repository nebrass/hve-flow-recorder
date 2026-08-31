// Per-frame capture engine. Runs in every frame (all_frames), stays dormant
// until the background session says recording is on, and forwards one message
// per user action with a wall-clock timestamp. The background owns the step
// list and the schema; this file owns targets, values, and timing.

(() => {
  let armed = false;
  let startEpoch = 0;
  let pendingChange = null; // { element, value, redacted, at }
  const scrollTimers = new Map();

  const KEY_ALLOWLIST = new Set([
    "Enter", "Tab", "Escape", "ArrowDown", "ArrowUp", "ArrowLeft",
    "ArrowRight", "PageDown", "PageUp", "Home", "End",
  ]);

  const INTERACTIVE_ANCESTOR =
    "a[href],button,input,select,textarea,summary,label," +
    '[role="button"],[role="link"],[role="menuitem"],[role="tab"],' +
    '[role="option"],[role="checkbox"],[role="radio"],[role="treeitem"]';

  // Same-origin frame index path; null when a cross-origin ancestor blocks
  // the walk (the step then relies on its selectors alone — the replayer's
  // accessibility snapshot pierces frames).
  function framePath() {
    const path = [];
    let win = window;
    try {
      while (win !== win.top) {
        const parent = win.parent;
        let found = -1;
        for (let i = 0; i < parent.frames.length; i += 1) {
          if (parent.frames[i] === win) { found = i; break; }
        }
        if (found < 0) return null;
        path.unshift(found);
        win = parent;
      }
    } catch {
      return null;
    }
    return path.length ? path : undefined;
  }
  const FRAME = framePath();

  function now() {
    return Math.max(0, Date.now() - startEpoch);
  }

  function send(step) {
    if (!armed) return;
    if (FRAME) step.frame = FRAME;
    step.hveT = now();
    try {
      ext.runtime.sendMessage({ kind: "hve-step", step });
    } catch {
      // Extension reloaded mid-session; go dormant instead of throwing on
      // every subsequent event in the page.
      armed = false;
    }
  }

  function interactiveTarget(raw) {
    if (!raw || raw.nodeType !== 1) return raw;
    if (HveSelectors.accessibleName(raw)) return raw;
    let node = raw;
    for (let depth = 0; node && depth < 5; depth += 1) {
      if (node.matches && node.matches(INTERACTIVE_ANCESTOR)) return node;
      node = node.parentElement;
    }
    return raw;
  }

  function isSecretField(el) {
    if (!el || !el.getAttribute) return false;
    if ((el.getAttribute("type") || "").toLowerCase() === "password") return true;
    return /(?:^|\s)(?:current|new)-password(?:\s|$)/
      .test(el.getAttribute("autocomplete") || "");
  }

  function flushChange() {
    if (!pendingChange) return;
    const { element, value, redacted, at } = pendingChange;
    pendingChange = null;
    const step = {
      type: "change",
      selectors: HveSelectors.selectorsFor(element),
      value: redacted ? "" : value,
    };
    if (redacted) {
      step.note = "redacted secret field — the export never carries this value";
    }
    if (FRAME) step.frame = FRAME;
    step.hveT = Math.max(0, at - startEpoch);
    try {
      ext.runtime.sendMessage({ kind: "hve-step", step });
    } catch {
      armed = false;
    }
  }

  function onPointer(event, type) {
    if (!armed || !event.isTrusted) return;
    const raw = event.composedPath ? event.composedPath()[0] : event.target;
    const target = interactiveTarget(raw);
    if (pendingChange && pendingChange.element !== target) flushChange();
    const rect = target.getBoundingClientRect
      ? target.getBoundingClientRect() : { left: 0, top: 0 };
    send({
      type,
      selectors: HveSelectors.selectorsFor(target),
      offsetX: Math.round(event.clientX - rect.left),
      offsetY: Math.round(event.clientY - rect.top),
    });
  }

  function onInput(event) {
    if (!armed || !event.isTrusted) return;
    const el = event.target;
    if (!el || el.nodeType !== 1) return;
    const editable = el.matches("input,textarea,select") || el.isContentEditable;
    if (!editable) return;
    if (pendingChange && pendingChange.element !== el) flushChange();
    pendingChange = {
      element: el,
      value: el.matches("select") ? el.value
        : (el.isContentEditable ? el.textContent : el.value),
      redacted: isSecretField(el),
      at: Date.now(),
    };
    if (el.matches("select")) flushChange(); // a select commits immediately
  }

  function onKeydown(event) {
    if (!armed || !event.isTrusted) return;
    if (!KEY_ALLOWLIST.has(event.key)) return;
    if (event.key === "Enter" || event.key === "Tab") flushChange();
    send({ type: "keyDown", key: event.key });
    send({ type: "keyUp", key: event.key });
  }

  function onScroll(event) {
    if (!armed) return;
    const target = event.target;
    const isPage = target === document || target === document.documentElement
      || target === document.body;
    const key = isPage ? "page" : target;
    clearTimeout(scrollTimers.get(key));
    scrollTimers.set(key, setTimeout(() => {
      scrollTimers.delete(key);
      // A pending typed value predates this scroll; emit it first so the
      // step list stays chronological (first-recording lesson: type → scroll
      // → click appended the change after the scroll, out of order).
      flushChange();
      if (isPage) {
        send({ type: "scroll", x: Math.round(window.scrollX),
               y: Math.round(window.scrollY) });
      } else if (target.nodeType === 1) {
        send({ type: "scroll", selectors: HveSelectors.selectorsFor(target),
               x: Math.round(target.scrollLeft),
               y: Math.round(target.scrollTop) });
      }
    }, 400));
  }

  function arm(epoch) {
    startEpoch = epoch;
    armed = true;
  }

  function disarm() {
    flushChange();
    armed = false;
  }

  window.addEventListener("click", (e) => onPointer(e, "click"), true);
  window.addEventListener("dblclick", (e) => onPointer(e, "doubleClick"), true);
  window.addEventListener("input", onInput, true);
  window.addEventListener("change", onInput, true);
  window.addEventListener("keydown", onKeydown, true);
  window.addEventListener("scroll", onScroll, true);
  window.addEventListener("blur", () => flushChange(), true);
  window.addEventListener("beforeunload", () => flushChange());

  ext.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || !message.kind) return undefined;
    if (message.kind === "hve-arm") {
      arm(message.startEpoch);
      sendResponse({ ok: true });
    } else if (message.kind === "hve-disarm") {
      disarm();
      sendResponse({ ok: true });
    } else if (message.kind === "hve-describe" && window === window.top) {
      // Session start: the top frame reports what the initial
      // setViewport + navigate steps should carry.
      sendResponse({
        url: location.href,
        width: window.innerWidth,
        height: window.innerHeight,
        deviceScaleFactor: window.devicePixelRatio || 1,
      });
    }
    return undefined;
  });

  // A page loaded mid-session (navigation, new tab document): ask whether to arm.
  try {
    ext.runtime.sendMessage({ kind: "hve-status" }, (reply) => {
      if (ext.runtime.lastError) return;
      if (reply && reply.recording) arm(reply.startEpoch);
    });
  } catch {
    /* extension context gone; stay dormant */
  }
})();

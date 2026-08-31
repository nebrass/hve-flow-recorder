// Per-frame capture engine. Runs in every frame (all_frames), stays dormant
// until the background session says recording is on, and forwards one message
// per user action with a wall-clock timestamp. The background owns the step
// list and the schema; this file owns targets, values, and timing.

(() => {
  let armed = false;
  let startEpoch = 0;
  let maskTyped = false;
  let rhythmOff = false;
  let pendingChange = null; // { element, value, reason, at, firstAt, keyTimes }
  let lastHover = null;
  let frameBroadcast = null;
  let wheelBurst = null;     // coalesces a wheel/pinch burst into one custom step
  let pointerDrag = null;    // pointer-heuristic drag tracking
  let nativeDrag = null;     // HTML5 drag-and-drop tracking
  let suppressClickUntil = 0;
  let lastScrollEventAt = 0;
  const scrollTimers = new Map();
  const scrollLastEmit = new Map();

  const KEYTIME_QUANTUM_MS = 20; // inter-key deltas are a biometric; quantize
  const KEYTIME_CAP = 120;
  const DRAG_MIN_PX = 12;
  const WHEEL_BURST_GAP_MS = 300;

  const SCROLL_SETTLE_MS = 400;   // quiet time that ends a scroll journey
  const SCROLL_WAYPOINT_MS = 900; // long journeys emit intermediate positions

  const KEY_ALLOWLIST = new Set([
    "Enter", "Tab", "Escape", "ArrowDown", "ArrowUp", "ArrowLeft",
    "ArrowRight", "PageDown", "PageUp", "Home", "End",
  ]);

  const INTERACTIVE_ANCESTOR =
    "a[href],button,input,select,textarea,summary,label," +
    '[role="button"],[role="link"],[role="menuitem"],[role="tab"],' +
    '[role="option"],[role="checkbox"],[role="radio"],[role="treeitem"]';

  // ── frame identity ────────────────────────────────────────────────────
  // Same-origin ancestry is walkable directly; across origins each parent
  // assigns indices to its children by postMessage (window.frames order is
  // document order — the same index space DevTools frame paths use).
  function sameOriginPath() {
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
  let FRAME = sameOriginPath();

  function broadcastFrameIndices() {
    const base = window === window.top ? [] : FRAME;
    if (base === null || base === undefined && window !== window.top) return;
    for (let i = 0; i < window.frames.length; i += 1) {
      try {
        window.frames[i].postMessage(
          { __hveFrameIndexPath: (base || []).concat(i) }, "*");
      } catch { /* sandboxed child; selectors will have to carry it */ }
    }
  }

  window.addEventListener("message", (event) => {
    const path = event.data && event.data.__hveFrameIndexPath;
    if (!Array.isArray(path) || event.source !== window.parent) return;
    if (path.every((n) => Number.isInteger(n) && n >= 0)) {
      FRAME = path;
      broadcastFrameIndices(); // propagate downward
    }
  });

  // ── step plumbing ─────────────────────────────────────────────────────
  function now() {
    return Math.max(0, Date.now() - startEpoch);
  }

  function post(step) {
    try {
      ext.runtime.sendMessage({ kind: "hve-step", step });
    } catch {
      armed = false; // extension reloaded mid-session; go dormant
    }
  }

  function send(step) {
    if (!armed) return;
    if (FRAME) step.frame = FRAME;
    step.hveT = now();
    post(step);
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

  function redactionReason(el) {
    if (!el || !el.getAttribute) return null;
    if ((el.getAttribute("type") || "").toLowerCase() === "password") {
      return "redacted secret field — the export never carries this value";
    }
    if (/(?:^|\s)(?:current|new)-password(?:\s|$)/
      .test(el.getAttribute("autocomplete") || "")) {
      return "redacted secret field — the export never carries this value";
    }
    if (el.closest && el.closest("[data-hve-mask]")) {
      return "redacted — inside a data-hve-mask region";
    }
    if (maskTyped) {
      return "redacted — mask-all-typed-text is on";
    }
    return null;
  }

  function takePendingStep() {
    if (!pendingChange) return null;
    const { element, value, reason, at, firstAt, keyTimes } = pendingChange;
    pendingChange = null;
    const step = {
      type: "change",
      selectors: HveSelectors.selectorsFor(element),
      value: reason ? "" : value,
    };
    if (reason) step.note = reason;
    const typing = at - firstAt;
    if (typing > 250) step.typingMs = typing;
    if (keyTimes && keyTimes.length >= 3) step.keyTimes = keyTimes;
    if (FRAME) step.frame = FRAME;
    step.hveT = Math.max(0, at - startEpoch);
    return step;
  }

  function flushChange() {
    const step = takePendingStep();
    if (step) post(step);
  }

  // ── event handlers ────────────────────────────────────────────────────
  function onPointer(event, type) {
    if (!armed || !event.isTrusted) return;
    if (Date.now() < suppressClickUntil) return; // phantom click after a drag
    const raw = event.composedPath ? event.composedPath()[0] : event.target;
    const target = interactiveTarget(raw);
    if (pendingChange && pendingChange.element !== target) flushChange();
    const rect = target.getBoundingClientRect
      ? target.getBoundingClientRect() : { left: 0, top: 0 };
    const step = {
      type,
      selectors: HveSelectors.selectorsFor(target),
      offsetX: Math.round(event.clientX - rect.left),
      offsetY: Math.round(event.clientY - rect.top),
    };
    const tag = target.tagName ? target.tagName.toLowerCase() : "";
    if (tag === "html" || tag === "body") {
      step.note = "background click — delete this step if it was only a defocus";
    }
    send(step);
  }

  function onInput(event) {
    if (!armed || !event.isTrusted) return;
    const el = event.target;
    if (!el || el.nodeType !== 1) return;
    if (el.matches('input[type="file"]')) {
      // Choosing a file is not typing: record which file names were picked so
      // replay can stage and upload them. Never the bytes.
      send({
        type: "customStep",
        name: "hve-upload",
        parameters: {
          selectors: HveSelectors.selectorsFor(el),
          files: Array.from(el.files || []).map((file) => file.name),
        },
      });
      return;
    }
    const editable = el.matches("input,textarea,select") || el.isContentEditable;
    if (!editable) return;
    if (pendingChange && pendingChange.element !== el) flushChange();
    const at = Date.now();
    const previous = pendingChange; // same element from here on
    const keyTimes = previous ? previous.keyTimes : [];
    if (!rhythmOff && previous && keyTimes.length < KEYTIME_CAP) {
      const delta = at - previous.at;
      if (delta > 0) {
        keyTimes.push(Math.round(delta / KEYTIME_QUANTUM_MS) * KEYTIME_QUANTUM_MS);
      }
    }
    pendingChange = {
      element: el,
      value: el.matches("select") ? el.value
        : (el.isContentEditable ? el.textContent : el.value),
      reason: redactionReason(el),
      at,
      firstAt: previous ? previous.firstAt : at,
      keyTimes,
    };
    if (el.matches("select")) flushChange(); // a select commits immediately
  }

  // ── wheel / pinch (trackpad pinch arrives as wheel with ctrlKey — MDN) ──
  function closeWheelBurst() {
    const burst = wheelBurst;
    wheelBurst = null;
    if (!burst) return;
    clearTimeout(burst.timer);
    // Ordinary wheel scrolling is already captured as scroll steps; a burst
    // matters when it zoomed (ctrl/pinch) or the page consumed it without
    // scrolling (canvas surfaces like a report visual).
    if (!burst.ctrl && lastScrollEventAt >= burst.start - 50) return;
    send({
      type: "customStep",
      name: "hve-wheel",
      parameters: {
        selectors: HveSelectors.selectorsFor(burst.target),
        x: burst.x,
        y: burst.y,
        deltaX: Math.round(burst.dx),
        deltaY: Math.round(burst.dy),
        ctrl: burst.ctrl,
      },
    });
  }

  function onWheel(event) {
    if (!armed || !event.isTrusted) return;
    const at = Date.now();
    if (wheelBurst
        && (at - wheelBurst.last > WHEEL_BURST_GAP_MS
            || wheelBurst.ctrl !== event.ctrlKey)) {
      closeWheelBurst();
    }
    if (!wheelBurst) {
      const raw = event.composedPath ? event.composedPath()[0] : event.target;
      wheelBurst = {
        target: raw && raw.nodeType === 1 ? raw : document.documentElement,
        x: Math.round(event.clientX),
        y: Math.round(event.clientY),
        dx: 0, dy: 0,
        ctrl: event.ctrlKey,
        start: at, last: at, timer: null,
      };
    }
    wheelBurst.dx += event.deltaX;
    wheelBurst.dy += event.deltaY;
    wheelBurst.last = at;
    clearTimeout(wheelBurst.timer);
    wheelBurst.timer = setTimeout(closeWheelBurst, WHEEL_BURST_GAP_MS + 50);
  }

  // ── drag: HTML5 DnD plus a pointer heuristic (neither DevTools Recorder
  //    nor Playwright codegen records drags — see docs/research.md) ────────
  function isDragCandidate(el) {
    return Boolean(el && el.nodeType === 1
      && (el.matches(INTERACTIVE_ANCESTOR)
          || (el.closest && el.closest('[draggable="true"]'))));
  }

  function onPointerDown(event) {
    if (!armed || !event.isTrusted || event.button !== 0) return;
    const raw = event.composedPath ? event.composedPath()[0] : event.target;
    pointerDrag = {
      downTarget: raw,
      x0: event.clientX, y0: event.clientY,
      at: Date.now(), dist: 0, path: [], lastWaypoint: 0, scrolled: false,
    };
  }

  function onPointerMove(event) {
    if (!pointerDrag || !event.isTrusted) return;
    const dist = Math.hypot(event.clientX - pointerDrag.x0,
                            event.clientY - pointerDrag.y0);
    pointerDrag.dist = Math.max(pointerDrag.dist, dist);
    const at = Date.now();
    if (at - pointerDrag.lastWaypoint > 150 && pointerDrag.path.length < 40) {
      pointerDrag.lastWaypoint = at;
      pointerDrag.path.push({
        x: Math.round(event.clientX),
        y: Math.round(event.clientY),
        t: at - pointerDrag.at,
      });
    }
  }

  function onPointerUp(event) {
    const drag = pointerDrag;
    pointerDrag = null;
    if (!drag || !armed || !event.isTrusted || nativeDrag) return;
    if (drag.dist < DRAG_MIN_PX || drag.scrolled) return; // click / scrollbar
    const upRaw = event.composedPath ? event.composedPath()[0] : event.target;
    const from = interactiveTarget(drag.downTarget);
    const to = interactiveTarget(upRaw);
    if (from === to && drag.dist < 40) return; // wiggle on one element
    // Text selection also looks like down-move-up; require a drag-shaped end.
    if (!isDragCandidate(from) && !isDragCandidate(to)) return;
    suppressClickUntil = Date.now() + 150;
    send({
      type: "customStep",
      name: "hve-drag",
      parameters: {
        kind: "pointer",
        from: HveSelectors.selectorsFor(from),
        to: HveSelectors.selectorsFor(to),
        path: drag.path,
      },
    });
  }

  function onDragStart(event) {
    if (!armed || !event.isTrusted) return;
    const raw = event.composedPath ? event.composedPath()[0] : event.target;
    nativeDrag = { from: HveSelectors.selectorsFor(interactiveTarget(raw)) };
  }

  function onDrop(event) {
    if (!armed || !event.isTrusted || !nativeDrag) return;
    const raw = event.composedPath ? event.composedPath()[0] : event.target;
    suppressClickUntil = Date.now() + 150;
    send({
      type: "customStep",
      name: "hve-drag",
      parameters: {
        kind: "html5",
        from: nativeDrag.from,
        to: HveSelectors.selectorsFor(interactiveTarget(raw)),
      },
    });
  }

  function onDragEnd() {
    nativeDrag = null;
  }

  function onKeydown(event) {
    if (!armed || !event.isTrusted) return;
    if (!KEY_ALLOWLIST.has(event.key)) return;
    if (event.key === "Enter" || event.key === "Tab") flushChange();
    send({ type: "keyDown", key: event.key });
    send({ type: "keyUp", key: event.key });
  }

  function scrollStepFor(target, isPage) {
    if (isPage) {
      return { type: "scroll", x: Math.round(window.scrollX),
               y: Math.round(window.scrollY) };
    }
    if (target.nodeType !== 1) return null;
    return { type: "scroll", selectors: HveSelectors.selectorsFor(target),
             x: Math.round(target.scrollLeft),
             y: Math.round(target.scrollTop) };
  }

  function onScroll(event) {
    if (!armed) return;
    lastScrollEventAt = Date.now();
    if (pointerDrag) pointerDrag.scrolled = true; // scrollbar drag, not a DnD
    const target = event.target;
    const isPage = target === document || target === document.documentElement
      || target === document.body;
    const key = isPage ? "page" : target;
    // A pending typed value predates this scroll; emit it first so the step
    // list stays chronological.
    flushChange();
    // Long journeys emit waypoints so replay can retrace the path instead of
    // easing straight to the end.
    const lastEmit = scrollLastEmit.get(key) || 0;
    const at = Date.now();
    if (at - lastEmit > SCROLL_WAYPOINT_MS && lastEmit !== 0) {
      scrollLastEmit.set(key, at);
      const waypoint = scrollStepFor(target, isPage);
      if (waypoint) send(waypoint);
    } else if (lastEmit === 0) {
      scrollLastEmit.set(key, at); // journey start; no step yet
    }
    clearTimeout(scrollTimers.get(key));
    scrollTimers.set(key, setTimeout(() => {
      scrollTimers.delete(key);
      scrollLastEmit.delete(key);
      const step = scrollStepFor(target, isPage);
      if (step) send(step);
    }, SCROLL_SETTLE_MS));
  }

  function onHoverTrack(event) {
    if (event.isTrusted) lastHover = event.target;
  }

  function arm(options) {
    startEpoch = options.startEpoch;
    maskTyped = Boolean(options.maskTyped);
    rhythmOff = Boolean(options.rhythmOff);
    armed = true;
    broadcastFrameIndices();
    clearInterval(frameBroadcast);
    frameBroadcast = setInterval(broadcastFrameIndices, 2000);
  }

  function disarm() {
    armed = false;
    clearInterval(frameBroadcast);
    frameBroadcast = null;
  }

  window.addEventListener("click", (e) => onPointer(e, "click"), true);
  window.addEventListener("dblclick", (e) => onPointer(e, "doubleClick"), true);
  window.addEventListener("input", onInput, true);
  window.addEventListener("change", onInput, true);
  window.addEventListener("keydown", onKeydown, true);
  window.addEventListener("scroll", onScroll, true);
  window.addEventListener("wheel", onWheel, { capture: true, passive: true });
  window.addEventListener("pointerdown", onPointerDown, { capture: true, passive: true });
  window.addEventListener("pointermove", onPointerMove, { capture: true, passive: true });
  window.addEventListener("pointerup", onPointerUp, true);
  window.addEventListener("dragstart", onDragStart, true);
  window.addEventListener("drop", onDrop, true);
  window.addEventListener("dragend", onDragEnd, true);
  window.addEventListener("mouseover", onHoverTrack, { capture: true, passive: true });
  window.addEventListener("blur", () => flushChange(), true);
  window.addEventListener("beforeunload", () => flushChange());

  ext.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || !message.kind) return undefined;
    if (message.kind === "hve-arm") {
      arm(message);
      sendResponse({ ok: true });
    } else if (message.kind === "hve-disarm") {
      // Hand the pending typed value back in the reply: a fire-and-forget
      // flush can lose the race against the session closing.
      const pending = takePendingStep();
      disarm();
      sendResponse({ ok: true, pending });
    } else if (message.kind === "hve-mask") {
      maskTyped = Boolean(message.maskTyped);
      sendResponse({ ok: true });
    } else if (message.kind === "hve-rhythm") {
      rhythmOff = Boolean(message.rhythmOff);
      sendResponse({ ok: true });
    } else if (message.kind === "hve-hover") {
      const target = interactiveTarget(lastHover);
      if (armed && target && target.nodeType === 1) {
        send({ type: "hover", selectors: HveSelectors.selectorsFor(target) });
        sendResponse({ ok: true });
      } else {
        sendResponse({ ok: false });
      }
    } else if (message.kind === "hve-describe" && window === window.top) {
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
      if (reply && reply.recording) arm(reply);
    });
  } catch {
    /* extension context gone; stay dormant */
  }
})();

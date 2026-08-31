// Selector generation. v0.2 rides two vendored engines (see docs/research.md):
// dom-accessibility-api computes spec-true accessible names (the half of the
// DevTools Recorder engine that lives behind browser-internal bindings and
// cannot be ported), and @medv/finder generates optimal unique CSS selectors.
// Order and attribute priority mirror Chromium's SelectorComputer verbatim:
// aria, css, xpath, pierce, text; data-testid … data-testing. Unlike upstream
// we uniqueness-check the aria form before shipping it.

const HveSelectors = (() => {
  const vendor = globalThis.HveVendor || {};

  // Chromium SelectorComputer's CSS attribute priority, verbatim.
  const PRIORITY_ATTRS = [
    "data-testid", "data-test", "data-qa", "data-cy",
    "data-test-id", "data-qa-id", "data-testing",
  ];

  const INTERACTIVE = [
    "a[href]", "button", "input", "select", "textarea", "summary",
    "[role]", "[aria-label]", "[aria-labelledby]", "[tabindex]", "[onclick]",
    "[contenteditable]",
  ].join(",");

  const IMPLICIT_ROLES = new Map(Object.entries({
    a: "link", button: "button", select: "combobox", textarea: "textbox",
    summary: "button", img: "img", nav: "navigation", main: "main",
    h1: "heading", h2: "heading", h3: "heading",
  }));

  function collapse(text) {
    return (text || "").replace(/\s+/g, " ").trim();
  }

  function accessibleName(el) {
    if (!el || el.nodeType !== 1) return "";
    if (typeof vendor.computeAccessibleName === "function") {
      try {
        return collapse(vendor.computeAccessibleName(el));
      } catch { /* fall through to the heuristic */ }
    }
    const label = collapse(el.getAttribute("aria-label"));
    if (label) return label;
    const text = collapse(el.textContent);
    return text.length <= 64 ? text : "";
  }

  function roleOf(el) {
    if (!el || el.nodeType !== 1) return "";
    if (typeof vendor.getRole === "function") {
      try {
        return vendor.getRole(el) || "";
      } catch { /* fall through */ }
    }
    const explicit = collapse(el.getAttribute("role"));
    if (explicit) return explicit.split(" ")[0];
    return IMPLICIT_ROLES.get(el.tagName.toLowerCase()) || "";
  }

  // Uniqueness among interactive candidates only: spec accname per node is
  // not free, and a click target that is not interactive-shaped rarely earns
  // an aria selector anyway.
  function ariaSelector(el) {
    const name = accessibleName(el);
    if (!name || name.length > 96) return null;
    const role = roleOf(el);
    let sameName = 0;
    let sameNameAndRole = 0;
    const candidates = el.ownerDocument.querySelectorAll(INTERACTIVE);
    for (let i = 0; i < candidates.length && i < 400; i += 1) {
      if (accessibleName(candidates[i]) !== name) continue;
      sameName += 1;
      if (roleOf(candidates[i]) === role) sameNameAndRole += 1;
      if (sameName > 3) break;
    }
    if (sameName === 1) return `aria/${name}`;
    if (role && sameNameAndRole === 1) return `aria/${name}[role="${role}"]`;
    return null;
  }

  function stableClass(cls) {
    return /^[A-Za-z][A-Za-z_-]*$/.test(cls) && cls.length < 30;
  }

  function cssEscape(value) {
    return (globalThis.CSS && CSS.escape) ? CSS.escape(value) : value;
  }

  // Fast path before finder: a priority attribute or a stable unique id is
  // better than anything a walker can compose.
  function anchoredSelector(el, scope) {
    const id = el.id;
    if (id && !/^\d|^:|--|[0-9a-f]{8}-[0-9a-f]{4}/i.test(id)
        && (id.match(/\d/g) || []).length <= 2) {
      const sel = `#${cssEscape(id)}`;
      try {
        if (scope.querySelectorAll(sel).length === 1) return sel;
      } catch { /* fall through */ }
    }
    for (const attr of PRIORITY_ATTRS) {
      const value = el.getAttribute(attr);
      if (value && value.length < 40) {
        const sel = `[${attr}="${cssEscape(value)}"]`;
        try {
          if (scope.querySelectorAll(sel).length === 1) return sel;
        } catch { /* fall through */ }
      }
    }
    return null;
  }

  function legacyCssPath(el, scope) {
    const segments = [];
    let node = el;
    for (let depth = 0; node && node.tagName && depth < 6; depth += 1) {
      const tag = node.tagName.toLowerCase();
      let segment = tag + Array.from(node.classList || [])
        .filter(stableClass).slice(0, 2)
        .map((cls) => `.${cssEscape(cls)}`).join("");
      const parent = node.parentElement;
      if (parent) {
        const siblings = Array.from(parent.children)
          .filter((child) => child.tagName === node.tagName);
        if (siblings.length > 1) {
          segment += `:nth-of-type(${siblings.indexOf(node) + 1})`;
        }
      }
      segments.unshift(segment);
      const candidate = segments.join(" > ");
      try {
        if (scope.querySelectorAll(candidate).length === 1) return candidate;
      } catch {
        return null;
      }
      node = node.parentElement;
    }
    return null;
  }

  function cssSelector(el) {
    const root = el.getRootNode();
    const inShadow = root instanceof ShadowRoot;
    const scope = inShadow ? root : el.ownerDocument;
    const anchored = anchoredSelector(el, scope);
    if (anchored) return anchored;
    if (typeof vendor.finder === "function") {
      try {
        return vendor.finder(el, {
          root: inShadow ? root : el.ownerDocument.body,
          timeoutMs: 300,
          className: stableClass,
          attr: (name, value) =>
            PRIORITY_ATTRS.includes(name) && String(value).length < 40,
        });
      } catch { /* finder gave up; use the walker */ }
    }
    return legacyCssPath(el, scope);
  }

  function xpathSelector(el) {
    const parts = [];
    let node = el;
    while (node && node.nodeType === 1 && node.tagName.toLowerCase() !== "html") {
      const tag = node.tagName.toLowerCase();
      let index = 1;
      let sibling = node.previousElementSibling;
      while (sibling) {
        if (sibling.tagName === node.tagName) index += 1;
        sibling = sibling.previousElementSibling;
      }
      parts.unshift(`${tag}[${index}]`);
      node = node.parentElement;
    }
    return parts.length ? `xpath//html/${parts.join("/")}` : null;
  }

  function textSelector(el) {
    const text = collapse(el.innerText || "");
    if (text.length < 4 || text.length > 40) return null;
    return `text/${text}`;
  }

  // Chromium's order: aria, css, xpath, pierce, text. The pierce form carries
  // the shadow-scoped css when the target lives inside a shadow root.
  function selectorsFor(el) {
    const groups = [];
    const inShadow = el.getRootNode() instanceof ShadowRoot;
    const aria = ariaSelector(el);
    if (aria) groups.push([aria]);
    const css = cssSelector(el);
    if (css && !inShadow) groups.push([css]);
    if (!inShadow) {
      const xpath = xpathSelector(el);
      if (xpath) groups.push([xpath]);
    }
    if (css && inShadow) groups.push([`pierce/${css}`]);
    const text = textSelector(el);
    if (text) groups.push([text]);
    return groups.length ? groups : [["xpath//html"]];
  }

  return { selectorsFor, accessibleName, roleOf, ariaSelector, cssSelector,
           xpathSelector, textSelector };
})();

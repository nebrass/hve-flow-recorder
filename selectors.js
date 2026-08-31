// Selector generation, aria-first — mirroring the preference order the
// DevTools Recorder exports use (aria → css → xpath → text, pierce for
// shadow DOM), so downstream replay tooling resolves our exports the same
// way it resolves native ones. Everything returns null rather than a bad
// selector; the caller keeps whichever forms exist.

const HveSelectors = (() => {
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

  const INPUT_ROLES = new Map(Object.entries({
    button: "button", submit: "button", reset: "button",
    checkbox: "checkbox", radio: "radio", range: "slider",
    search: "searchbox", email: "textbox", text: "textbox",
    tel: "textbox", url: "textbox", password: "textbox", number: "spinbutton",
  }));

  function collapse(text) {
    return (text || "").replace(/\s+/g, " ").trim();
  }

  function roleOf(el) {
    const explicit = collapse(el.getAttribute && el.getAttribute("role"));
    if (explicit) return explicit.split(" ")[0];
    const tag = el.tagName ? el.tagName.toLowerCase() : "";
    if (tag === "input") {
      return INPUT_ROLES.get((el.getAttribute("type") || "text").toLowerCase()) || "textbox";
    }
    if (tag === "a" && !el.hasAttribute("href")) return "";
    return IMPLICIT_ROLES.get(tag) || "";
  }

  function accessibleName(el) {
    if (!el || !el.getAttribute) return "";
    const label = collapse(el.getAttribute("aria-label"));
    if (label) return label;
    const labelledBy = el.getAttribute("aria-labelledby");
    if (labelledBy) {
      const parts = labelledBy.split(/\s+/)
        .map((id) => el.ownerDocument.getElementById(id))
        .filter(Boolean)
        .map((node) => collapse(node.textContent));
      const joined = collapse(parts.join(" "));
      if (joined) return joined;
    }
    if (el.labels && el.labels.length) {
      const fromLabel = collapse(el.labels[0].textContent);
      if (fromLabel) return fromLabel;
    }
    const alt = collapse(el.getAttribute("alt"));
    if (alt) return alt;
    const placeholder = collapse(el.getAttribute("placeholder"));
    if (placeholder) return placeholder;
    const title = collapse(el.getAttribute("title"));
    if (title) return title;
    const text = collapse(el.textContent);
    if (text && text.length <= 64) return text;
    return "";
  }

  // Uniqueness among interactive candidates only: computing the accessible
  // name of every node on a large page per event is too slow, and a click
  // target that is not interactive-shaped rarely earns an aria selector.
  function ariaSelector(el) {
    const name = accessibleName(el);
    if (!name) return null;
    const role = roleOf(el);
    const doc = el.ownerDocument;
    let sameName = 0;
    let sameNameAndRole = 0;
    for (const candidate of doc.querySelectorAll(INTERACTIVE)) {
      if (accessibleName(candidate) !== name) continue;
      sameName += 1;
      if (roleOf(candidate) === role) sameNameAndRole += 1;
      if (sameName > 3) break;
    }
    if (sameName === 1) return `aria/${name}`;
    if (role && sameNameAndRole === 1) return `aria/${name}[role="${role}"]`;
    return null;
  }

  function stableId(el) {
    const id = el.id;
    if (!id) return null;
    // Reject framework-generated ids: digits-heavy, uuid-ish, react-ish.
    if (/^\d|^:|--|[0-9a-f]{8}-[0-9a-f]{4}/i.test(id)) return null;
    if ((id.match(/\d/g) || []).length > 2) return null;
    return id;
  }

  function stableClasses(el) {
    return Array.from(el.classList || [])
      .filter((cls) => /^[A-Za-z][A-Za-z_-]*$/.test(cls) && cls.length < 30)
      .slice(0, 2);
  }

  function cssEscape(value) {
    return (globalThis.CSS && CSS.escape) ? CSS.escape(value) : value;
  }

  function segmentFor(el) {
    const tag = el.tagName.toLowerCase();
    const id = stableId(el);
    if (id) return { text: `#${cssEscape(id)}`, anchored: true };
    for (const attr of ["data-testid", "data-test", "data-cy", "name"]) {
      const value = el.getAttribute && el.getAttribute(attr);
      if (value && value.length < 40) {
        return { text: `${tag}[${attr}="${cssEscape(value)}"]`, anchored: false };
      }
    }
    let text = tag + stableClasses(el).map((cls) => `.${cssEscape(cls)}`).join("");
    const parent = el.parentElement;
    if (parent) {
      const siblings = Array.from(parent.children)
        .filter((child) => child.tagName === el.tagName);
      if (siblings.length > 1) {
        text += `:nth-of-type(${siblings.indexOf(el) + 1})`;
      }
    }
    return { text, anchored: false };
  }

  function cssSelector(el) {
    const root = el.getRootNode();
    const scope = root.querySelectorAll ? root : el.ownerDocument;
    const segments = [];
    let node = el;
    for (let depth = 0; node && node.tagName && depth < 6; depth += 1) {
      const segment = segmentFor(node);
      segments.unshift(segment.text);
      const candidate = segments.join(" > ");
      try {
        if (scope.querySelectorAll(candidate).length === 1) return candidate;
      } catch {
        return null;
      }
      if (segment.anchored) break;
      node = node.parentElement;
    }
    const candidate = segments.join(" > ");
    try {
      return scope.querySelectorAll(candidate).length === 1 ? candidate : null;
    } catch {
      return null;
    }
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
    return parts.length ? `xpath///html/${parts.join("/")}`.replace("xpath///", "xpath//") : null;
  }

  function textSelector(el) {
    const text = collapse(el.innerText || "");
    if (text.length < 4 || text.length > 40) return null;
    return `text/${text}`;
  }

  function selectorsFor(el) {
    const groups = [];
    const inShadow = el.getRootNode() instanceof ShadowRoot;
    const aria = ariaSelector(el);
    if (aria) groups.push([aria]);
    const css = cssSelector(el);
    if (css) groups.push([inShadow ? `pierce/${css}` : css]);
    if (!inShadow) {
      const xpath = xpathSelector(el);
      if (xpath) groups.push([xpath]);
    }
    const text = textSelector(el);
    if (text) groups.push([text]);
    return groups.length ? groups : [["xpath//html"]];
  }

  return { selectorsFor, accessibleName, roleOf, ariaSelector, cssSelector,
           xpathSelector, textSelector };
})();

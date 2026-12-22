// Browser popups drawn inside the page (#68, SPEC F1.2d).
//
// WebView2 shows `title` tooltips, `<select>` lists and context menus in
// windows of their own. Those belong to the browser process, so the app cannot
// exclude them from screen capture: with some runtime versions a shared screen
// shows them floating over nothing (WebView2Feedback #4544). Everything here stays inside the overlay's window,
// which is excluded.

const SHOW_DELAY_MS = 500;
const GAP = 6;

/** Text that already names the element for a screen reader. */
function hasName(el: Element): boolean {
  if (el.getAttribute("aria-label") || el.getAttribute("aria-labelledby")) return true;
  const labels = (el as HTMLInputElement).labels;
  return !!labels?.length || !!el.textContent?.trim();
}

/** Move `title` to `data-tip`; a screen reader still gets the text. */
function takeTitle(el: Element): void {
  const text = el.getAttribute("title");
  if (text === null) return;
  const before = el.getAttribute("data-tip");
  el.removeAttribute("title");
  // As the browser does it: the title is the name only when there is no other.
  const ours = before !== null && el.getAttribute("aria-label") === before;
  if (ours) el.removeAttribute("aria-label");
  el.removeAttribute("aria-description");
  if (!text) {
    el.removeAttribute("data-tip");
    return;
  }
  el.setAttribute("data-tip", text);
  el.setAttribute(hasName(el) ? "aria-description" : "aria-label", text);
}

/**
 * Show every `title`, present or future, as a tooltip inside the page. The
 * rest of the app keeps setting `title`, and links in an answer are covered.
 */
export function installTooltips(doc: Document): void {
  const win = doc.defaultView!;
  const tip = doc.createElement("div");
  tip.id = "tooltip";
  tip.hidden = true;
  tip.setAttribute("aria-hidden", "true"); // the element itself carries the text
  tip.setAttribute("popover", "manual"); // above an open list
  doc.body.append(tip);

  let target: Element | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const hide = (): void => {
    clearTimeout(timer);
    target = null;
    tip.hidden = true;
    if (tip.matches(":popover-open")) tip.hidePopover();
  };
  const show = (): void => {
    const text = target?.getAttribute("data-tip");
    if (!target?.isConnected || !text) return hide();
    tip.textContent = text;
    tip.hidden = false;
    tip.showPopover?.();
    const r = target.getBoundingClientRect();
    const t = tip.getBoundingClientRect();
    const below = r.bottom + GAP;
    const top = below + t.height <= win.innerHeight ? below : Math.max(0, r.top - GAP - t.height);
    tip.style.top = `${top}px`;
    tip.style.left = `${Math.max(0, Math.min(r.left, win.innerWidth - t.width))}px`;
  };
  const start = (el: Element | null): void => {
    if (el === target) return;
    hide();
    if (!el) return;
    target = el;
    timer = setTimeout(show, SHOW_DELAY_MS);
  };
  const tipped = (e: Event): Element | null => (e.target as Element | null)?.closest?.("[data-tip]") ?? null;

  doc.addEventListener("pointerover", (e) => start(tipped(e)));
  doc.addEventListener("focusin", (e) => {
    const el = tipped(e);
    if (el?.matches(":focus-visible")) start(el);
  });
  for (const type of ["pointerleave", "focusout", "pointerdown", "keydown", "wheel"]) {
    // Capture: a component may stop the event.
    doc.addEventListener(type, hide, { capture: true, passive: true });
  }
  // `pointerleave` on the document when the pointer leaves the window.
  doc.documentElement.addEventListener("pointerleave", hide);
  win.addEventListener("blur", hide);

  doc.querySelectorAll("[title]").forEach(takeTitle);
  new win.MutationObserver((changes) => {
    for (const c of changes) {
      if (c.type === "attributes") takeTitle(c.target as Element);
      c.addedNodes.forEach((n) => {
        if (n.nodeType !== 1) return;
        takeTitle(n as Element);
        (n as Element).querySelectorAll("[title]").forEach(takeTitle);
      });
    }
    // The state changed while its tooltip was open (e.g. a toggle), or it is gone.
    if (target && !target.isConnected) hide();
    else if (target && !tip.hidden && tip.textContent !== target.getAttribute("data-tip")) show();
  }).observe(doc.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["title"] });
}

/** Longest list shown at once by the fallback below. */
const LIST_ROWS = 8;

/**
 * styles.css draws `<select>` lists in the page (`appearance: base-select`,
 * WebView2 135 and later). An older runtime would open a separate window, so
 * there a select unfolds in place as a list box instead.
 */
export function installSelects(doc: Document, supported = !!doc.defaultView?.CSS?.supports?.("appearance", "base-select")): void {
  if (supported) return;
  const closed = (t: EventTarget | null): HTMLSelectElement | null => {
    const el = (t as Element | null)?.closest?.("select") as HTMLSelectElement | null | undefined;
    return el && !el.multiple && !el.disabled && el.size <= 1 ? el : null;
  };
  const open = (el: HTMLSelectElement): void => {
    el.focus();
    el.size = Math.max(2, Math.min(LIST_ROWS, el.options.length));
    const close = (): void => {
      el.removeAttribute("size");
      el.removeEventListener("click", close);
      el.removeEventListener("blur", close);
      el.removeEventListener("keydown", onKey);
    };
    const onKey = (e: KeyboardEvent): void => {
      if (!["Enter", "Escape", "Tab"].includes(e.key)) return;
      if (e.key !== "Tab") e.preventDefault();
      e.stopPropagation();
      close();
    };
    // Added after this click has finished, or it would close the list at once.
    setTimeout(() => {
      el.addEventListener("click", close);
      el.addEventListener("blur", close);
      el.addEventListener("keydown", onKey);
    });
  };
  doc.addEventListener("mousedown", (e) => {
    const el = closed(e.target);
    if (!el) return;
    e.preventDefault();
    open(el);
  });
  doc.addEventListener("keydown", (e) => {
    const el = closed(e.target);
    const opens = e.key === " " || e.key === "Enter" || e.key === "F4" || (e.altKey && /^Arrow(Up|Down)$/.test(e.key));
    if (!el || !opens) return;
    e.preventDefault();
    open(el);
  });
}

/** The right-click menu is a separate window too; Ctrl+C / Ctrl+V still work. */
export function blockContextMenu(doc: Document): void {
  doc.addEventListener("contextmenu", (e) => e.preventDefault());
}

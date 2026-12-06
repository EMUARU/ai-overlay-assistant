/**
 * Resizable, collapsible, closable panes (transcript / answer / code) in the
 * main window. The state lives in localStorage: it is a per-machine view
 * preference, not an app setting.
 */

export type PaneId = "transcript" | "answer" | "code";
export const PANES: readonly PaneId[] = ["transcript", "answer", "code"];
export const PANE_LABEL: Record<PaneId, string> = { transcript: "逐字稿", answer: "回答", code: "程式碼" };

export interface PaneState {
  visible: boolean;
  collapsed: boolean;
  /** Share of the free height among expanded panes (flex-grow). */
  weight: number;
}
export type LayoutState = Record<PaneId, PaneState>;

export const DEFAULT_LAYOUT: LayoutState = {
  transcript: { visible: true, collapsed: false, weight: 1 },
  answer: { visible: true, collapsed: false, weight: 3 },
  code: { visible: true, collapsed: false, weight: 2 },
};

export const STORAGE_KEY = "paneLayout.v1";
/** Which preset is chosen, whether it was adjusted, and "my layout". */
export const PRESET_KEY = "paneLayout.preset.v1";

/** Layout presets (UX §8.6). "custom" is the user's last manual layout. */
export type PresetId = "interview" | "technical" | "answerOnly" | "custom";
export const PRESET_IDS: readonly PresetId[] = ["interview", "technical", "answerOnly", "custom"];
export const PRESET_LABEL: Record<PresetId, string> = {
  interview: "面試",
  technical: "技術面試",
  answerOnly: "只看回答",
  custom: "我的版面",
};
/** In-window shortcut (Alt+n) per preset; Alt+0 resets the layout. */
export const PRESET_KEYS: Record<PresetId, string> = { interview: "1", technical: "2", answerOnly: "3", custom: "4" };

export const PRESETS: Record<Exclude<PresetId, "custom">, LayoutState> = {
  // Code opens by itself when an answer has code (empty code pane shrinks).
  interview: {
    transcript: { visible: true, collapsed: false, weight: 1 },
    answer: { visible: true, collapsed: false, weight: 3 },
    code: { visible: true, collapsed: false, weight: 2 },
  },
  technical: {
    transcript: { visible: true, collapsed: true, weight: 1 },
    answer: { visible: true, collapsed: false, weight: 1 },
    code: { visible: true, collapsed: false, weight: 1 },
  },
  // Code goes back into the answer while its pane is hidden (F9.12).
  answerOnly: {
    transcript: { visible: false, collapsed: false, weight: 1 },
    answer: { visible: true, collapsed: false, weight: 1 },
    code: { visible: false, collapsed: false, weight: 1 },
  },
};

export interface PresetState {
  preset: PresetId;
  /** The chosen preset was changed by hand since it was applied. */
  adjusted: boolean;
  /** "My layout": the last manual layout, if any. */
  custom: LayoutState | null;
}

export function parsePresetState(raw: string | null | undefined): PresetState {
  const out: PresetState = { preset: "interview", adjusted: false, custom: null };
  if (!raw) return out;
  try {
    const d = JSON.parse(raw) as Partial<PresetState>;
    if (PRESET_IDS.includes(d.preset as PresetId)) out.preset = d.preset as PresetId;
    if (typeof d.adjusted === "boolean") out.adjusted = d.adjusted;
    if (d.custom && typeof d.custom === "object") out.custom = parseLayout(JSON.stringify(d.custom));
  } catch {
    return out;
  }
  if (out.preset === "custom" && !out.custom) out.preset = "interview";
  return out;
}

/** Weights after the splitter is moved by `pct` (−1…1) of the pair's height. */
export function nudgePair(weights: [number, number], heights: [number, number], pct: number): [number, number] {
  return resizePair(heights, weights, pct * (heights[0] + heights[1]));
}

/** Top pane's share of the pair, as a whole percent (for aria-valuenow). */
export function topShare(weights: [number, number]): number {
  const t = weights[0] + weights[1];
  return t > 0 ? Math.round((weights[0] / t) * 100) : 50;
}
/** Smallest height (px) a pane can be dragged to. */
export const MIN_PANE_PX = 48;

function clone(s: LayoutState): LayoutState {
  return structuredClone(s);
}

/** Saved layout merged over the defaults; anything malformed falls back. */
export function parseLayout(raw: string | null | undefined): LayoutState {
  const out = clone(DEFAULT_LAYOUT);
  if (!raw) return out;
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return out;
  }
  if (!data || typeof data !== "object") return out;
  for (const id of PANES) {
    const p = (data as Record<string, unknown>)[id] as Partial<PaneState> | undefined;
    if (!p || typeof p !== "object") continue;
    if (typeof p.visible === "boolean") out[id].visible = p.visible;
    if (typeof p.collapsed === "boolean") out[id].collapsed = p.collapsed;
    if (typeof p.weight === "number" && Number.isFinite(p.weight) && p.weight > 0) {
      out[id].weight = Math.min(Math.max(p.weight, 0.05), 20);
    }
  }
  if (!PANES.some((id) => out[id].visible)) out.answer.visible = true;
  return out;
}

/**
 * New flex weights for two neighbouring panes after dragging the splitter
 * between them by `delta` px. Their combined weight and height stay the same;
 * neither goes below `min` px.
 */
export function resizePair(
  heights: [number, number],
  weights: [number, number],
  delta: number,
  min = MIN_PANE_PX,
): [number, number] {
  const total = heights[0] + heights[1];
  const totalWeight = weights[0] + weights[1];
  if (total <= 0) return weights;
  const lo = Math.min(min, total / 2);
  const top = Math.min(Math.max(heights[0] + delta, lo), total - lo);
  const a = (totalWeight * top) / total;
  return [a, totalWeight - a];
}

/** Drives the panes inside `#panes`, their ⋯ menus and the layout menu. */
export class PaneLayout {
  state: LayoutState;
  presets: PresetState;
  /** Layout to go back to after "only this pane" (not saved). */
  private soloRestore: { id: PaneId; state: LayoutState } | null = null;
  /** The code pane has nothing to show: it shrinks to its title bar. */
  private codeEmpty = true;
  /** The user opened the empty code pane anyway (until it is collapsed again). */
  private codeOpenedEmpty = false;

  constructor(
    private readonly doc: Document,
    private readonly storage: Storage | undefined,
    private readonly onChange: () => void,
  ) {
    this.state = parseLayout(storage?.getItem(STORAGE_KEY));
    this.presets = parsePresetState(storage?.getItem(PRESET_KEY));
  }

  private pane(id: PaneId): HTMLElement {
    return this.doc.querySelector<HTMLElement>(`.pane[data-pane="${id}"]`)!;
  }

  bind(): void {
    for (const id of PANES) {
      const pane = this.pane(id);
      pane.querySelector(".pane-collapse")?.addEventListener("click", () => this.toggleCollapsed(id));
      const menu = pane.querySelector<HTMLElement>(".pane-menu");
      const more = pane.querySelector<HTMLElement>(".pane-more");
      more?.addEventListener("click", (e) => {
        e.stopPropagation();
        const open = !!menu?.hidden;
        this.closeMenus();
        if (menu && open) {
          menu.hidden = false;
          more.setAttribute("aria-expanded", "true");
          this.renderPaneMenu(id);
          menu.querySelector<HTMLElement>("button")?.focus();
        }
      });
      menu?.addEventListener("click", (e) => e.stopPropagation());
      menu?.addEventListener("keydown", (e) => {
        if (e.key !== "Escape") return;
        this.closeMenus();
        more?.focus();
      });
      const act = (sel: string, run: () => void) =>
        menu?.querySelector(sel)?.addEventListener("click", () => {
          run();
          this.closeMenus();
        });
      act(".pm-collapse", () => this.toggleCollapsed(id));
      act(".pm-solo", () => this.toggleSolo(id));
      act(".pm-hide", () => this.setVisible(id, false));
      // The whole title bar toggles the pane (its buttons keep their own job).
      pane.querySelector(".pane-head")?.addEventListener("click", (e) => {
        // Buttons (incl. ▾), the tool area (e.g. "1/3") and the ⋯ menu do
        // their own job; selecting the title text should not toggle either.
        if ((e.target as HTMLElement).closest("button, .pane-tools, .pane-menu")) return;
        if (this.doc.getSelection()?.toString()) return;
        this.toggleCollapsed(id);
      });
    }
    const menu = this.doc.querySelector<HTMLElement>("#layout-menu")!;
    const btn = this.doc.querySelector<HTMLElement>("#btn-layout");
    btn?.addEventListener("click", (e) => {
      e.stopPropagation();
      const open = menu.hidden;
      this.closeMenus();
      menu.hidden = !open;
      btn.setAttribute("aria-expanded", String(open));
      this.renderMenu();
    });
    menu.addEventListener("click", (e) => e.stopPropagation());
    menu.addEventListener("keydown", (e) => {
      if (e.key !== "Escape") return;
      this.closeMenus();
      btn?.focus();
    });
    this.doc.addEventListener("click", () => this.closeMenus());
    for (const box of menu.querySelectorAll<HTMLInputElement>("input[data-pane]")) {
      box.addEventListener("change", () => this.setVisible(box.dataset.pane as PaneId, box.checked));
    }
    for (const box of menu.querySelectorAll<HTMLInputElement>("input[data-expand]")) {
      box.addEventListener("change", () => this.setExpanded(box.dataset.expand as PaneId, box.checked));
    }
    for (const radio of menu.querySelectorAll<HTMLInputElement>('input[name="layout-preset"]')) {
      radio.addEventListener("change", () => radio.checked && this.applyPreset(radio.value as PresetId));
    }
    menu.querySelector("#btn-layout-reset")?.addEventListener("click", () => this.reset());
    this.render();
  }

  /** Close the layout menu and every pane ⋯ menu. */
  closeMenus(): void {
    const menu = this.doc.querySelector<HTMLElement>("#layout-menu");
    if (menu) menu.hidden = true;
    this.doc.querySelector("#btn-layout")?.setAttribute("aria-expanded", "false");
    for (const m of this.doc.querySelectorAll<HTMLElement>(".pane-menu")) m.hidden = true;
    for (const b of this.doc.querySelectorAll<HTMLElement>(".pane-more")) b.setAttribute("aria-expanded", "false");
  }

  /** In-window shortcuts: Alt+1…4 choose a preset, Alt+0 resets. */
  handleKey(e: KeyboardEvent): boolean {
    if (!e.altKey || e.ctrlKey || e.shiftKey || e.metaKey) return false;
    if (e.key === "0") {
      this.reset();
      return true;
    }
    const id = PRESET_IDS.find((p) => PRESET_KEYS[p] === e.key);
    if (!id) return false;
    this.applyPreset(id);
    return true;
  }

  applyPreset(id: PresetId): void {
    const target = id === "custom" ? this.presets.custom : PRESETS[id];
    if (!target) return; // no "my layout" yet
    this.soloRestore = null;
    this.state = clone(target);
    this.presets.preset = id;
    this.presets.adjusted = false;
    this.codeOpenedEmpty = false;
    this.commit(false);
    this.onChange();
  }

  /** Expanded (true) or collapsed to its title bar (false). */
  setExpanded(id: PaneId, expanded: boolean): void {
    if (this.isExpanded(id) !== expanded) this.toggleCollapsed(id);
  }

  /** "Only this pane": collapse the others; again restores the layout. */
  toggleSolo(id: PaneId): void {
    if (this.soloRestore?.id === id) {
      this.state = this.soloRestore.state;
      this.soloRestore = null;
      this.commit();
      this.onChange();
      return;
    }
    const before = clone(this.soloRestore?.state ?? this.state);
    for (const p of PANES) if (p !== id) this.state[p].collapsed = true;
    this.state[id].visible = true;
    this.state[id].collapsed = false;
    if (id === "code" && this.codeEmpty) this.codeOpenedEmpty = true;
    this.commit();
    this.soloRestore = { id, state: before };
    this.onChange();
  }

  isSolo(id: PaneId): boolean {
    return this.soloRestore?.id === id;
  }

  /** Visible and showing its content (not shrunk to the title bar). */
  isExpanded(id: PaneId): boolean {
    const p = this.state[id];
    return p.visible && !p.collapsed && !(id === "code" && this.codeEmpty && !this.codeOpenedEmpty);
  }

  isVisible(id: PaneId): boolean {
    return this.state[id].visible;
  }

  setCodeCount(n: number): void {
    const empty = n === 0;
    const count = this.pane("code").querySelector(".pane-count");
    if (count) count.textContent = n ? String(n) : "";
    if (empty === this.codeEmpty) return;
    this.codeEmpty = empty;
    this.codeOpenedEmpty = false;
    this.render();
  }

  setVisible(id: PaneId, visible: boolean): void {
    if (!visible && PANES.filter((p) => p !== id).every((p) => !this.state[p].visible)) {
      this.renderMenu(); // keep at least one pane: undo the unchecked box
      return;
    }
    this.state[id].visible = visible;
    if (visible) this.state[id].collapsed = false;
    this.commit();
    this.onChange();
  }

  toggleCollapsed(id: PaneId): void {
    if (id === "code" && this.codeEmpty) {
      // Empty code pane: open it to show its hint, or shut it again.
      this.codeOpenedEmpty = !this.isExpanded("code");
      if (this.codeOpenedEmpty) this.state.code.collapsed = false;
      this.commit();
      return;
    }
    this.state[id].collapsed = !this.state[id].collapsed;
    this.commit();
  }

  /** Back to the chosen preset's own proportions ("my layout" → 面試). */
  reset(): void {
    this.applyPreset(this.presets.preset === "custom" ? "interview" : this.presets.preset);
  }

  /** Save and redraw; a manual change (the default) becomes "my layout". */
  private commit(manual = true): void {
    if (manual) {
      this.presets.adjusted = this.presets.preset !== "custom";
      this.presets.custom = clone(this.state);
    }
    this.save();
    this.render();
  }

  private save(): void {
    this.storage?.setItem(STORAGE_KEY, JSON.stringify(this.state));
    this.storage?.setItem(PRESET_KEY, JSON.stringify(this.presets));
  }

  render(): void {
    const container = this.doc.querySelector<HTMLElement>("#panes")!;
    for (const s of container.querySelectorAll(".pane-splitter")) s.remove();
    let prev: PaneId | null = null;
    for (const id of PANES) {
      const pane = this.pane(id);
      const p = this.state[id];
      pane.hidden = !p.visible;
      const expanded = this.isExpanded(id);
      pane.classList.toggle("collapsed", !expanded);
      pane.classList.toggle("empty", id === "code" && this.codeEmpty);
      pane.style.flex = expanded ? `${p.weight} 1 0px` : "0 0 auto";
      const btn = pane.querySelector<HTMLElement>(".pane-collapse");
      if (btn) {
        btn.textContent = expanded ? "▾" : "▸";
        btn.title = expanded ? "收合" : "展開";
        // ▾ is the keyboard path for the same toggle as the title bar.
        btn.setAttribute("aria-expanded", String(expanded));
      }
      const head = pane.querySelector<HTMLElement>(".pane-head");
      if (head) head.title = expanded ? "點標題列收合" : "點標題列展開";
      if (!p.visible) continue;
      if (prev) container.insertBefore(this.splitter(), pane);
      prev = id;
    }
    this.renderRestore();
    this.renderMenu();
  }

  /** One button per closed pane, right under the panes: bring it back in place. */
  private renderRestore(): void {
    const bar = this.doc.querySelector<HTMLElement>("#pane-restore");
    if (!bar) return;
    const closed = PANES.filter((id) => !this.state[id].visible);
    bar.replaceChildren(
      ...closed.map((id) => {
        const b = this.doc.createElement("button");
        b.type = "button";
        b.className = "restore-chip";
        b.dataset.pane = id;
        b.textContent = `＋ ${PANE_LABEL[id]}`;
        b.title = `重新顯示「${PANE_LABEL[id]}」區塊`;
        b.addEventListener("click", () => this.setVisible(id, true));
        return b;
      }),
    );
    bar.hidden = closed.length === 0;
  }

  private renderMenu(): void {
    const visibleCount = PANES.filter((id) => this.state[id].visible).length;
    for (const box of this.doc.querySelectorAll<HTMLInputElement>("#layout-menu input[data-pane]")) {
      const id = box.dataset.pane as PaneId;
      box.checked = this.state[id].visible;
      // At least one pane stays shown (F9.11).
      const last = box.checked && visibleCount === 1;
      box.disabled = last;
      box.title = last ? "至少要顯示一個區塊" : "";
    }
    for (const box of this.doc.querySelectorAll<HTMLInputElement>("#layout-menu input[data-expand]")) {
      const id = box.dataset.expand as PaneId;
      box.checked = this.isExpanded(id);
      box.disabled = !this.state[id].visible;
    }
    for (const radio of this.doc.querySelectorAll<HTMLInputElement>('#layout-menu input[name="layout-preset"]')) {
      const id = radio.value as PresetId;
      radio.checked = this.presets.preset === id;
      if (id === "custom") radio.disabled = !this.presets.custom;
    }
    const note = this.doc.querySelector<HTMLElement>("#layout-adjusted");
    if (note) note.hidden = !this.presets.adjusted;
  }

  private renderPaneMenu(id: PaneId): void {
    const menu = this.pane(id).querySelector<HTMLElement>(".pane-menu");
    if (!menu) return;
    const collapse = menu.querySelector<HTMLElement>(".pm-collapse");
    if (collapse) collapse.textContent = this.isExpanded(id) ? "收合" : "展開";
    const solo = menu.querySelector<HTMLElement>(".pm-solo");
    if (solo) solo.textContent = this.isSolo(id) ? "恢復其他區塊" : "只看這個區塊";
    const hide = menu.querySelector<HTMLButtonElement>(".pm-hide");
    if (hide) {
      const last = PANES.filter((p) => p !== id).every((p) => !this.state[p].visible);
      hide.disabled = last;
      hide.title = last ? "至少要顯示一個區塊" : "";
    }
  }

  /** The nearest expanded pane before (dir -1) or after (dir 1) a splitter. */
  private neighbour(splitter: Element, dir: -1 | 1): PaneId | null {
    let el = dir < 0 ? splitter.previousElementSibling : splitter.nextElementSibling;
    while (el) {
      const id = (el as HTMLElement).dataset?.pane as PaneId | undefined;
      if (id && this.isExpanded(id)) return id;
      el = dir < 0 ? el.previousElementSibling : el.nextElementSibling;
    }
    return null;
  }

  private splitter(): HTMLElement {
    const s = this.doc.createElement("div");
    s.className = "pane-splitter";
    s.title = "拖曳調整高度；雙擊平分；選取後用 ↑ ↓ 調整（Shift 微調）";
    s.tabIndex = 0;
    s.setAttribute("role", "separator");
    s.setAttribute("aria-orientation", "horizontal");
    s.setAttribute("aria-label", "調整上下區塊高度");
    const pair = (): [PaneId, PaneId] | null => {
      const a = this.neighbour(s, -1);
      const b = this.neighbour(s, 1);
      return a && b ? [a, b] : null;
    };
    const setPair = (a: PaneId, b: PaneId, [wa, wb]: [number, number]) => {
      this.state[a].weight = wa;
      this.state[b].weight = wb;
      this.pane(a).style.flex = `${wa} 1 0px`;
      this.pane(b).style.flex = `${wb} 1 0px`;
      s.setAttribute("aria-valuenow", String(topShare([wa, wb])));
    };
    queueMicrotask(() => {
      const p = pair();
      if (p) s.setAttribute("aria-valuenow", String(topShare([this.state[p[0]].weight, this.state[p[1]].weight])));
    });
    s.setAttribute("aria-valuemin", "0");
    s.setAttribute("aria-valuemax", "100");
    s.addEventListener("dblclick", () => {
      const p = pair();
      if (!p) return;
      const avg = (this.state[p[0]].weight + this.state[p[1]].weight) / 2;
      setPair(p[0], p[1], [avg, avg]);
      this.commit();
    });
    s.addEventListener("keydown", (e) => {
      if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
      const p = pair();
      if (!p) return;
      e.preventDefault();
      const step = (e.shiftKey ? 0.01 : 0.05) * (e.key === "ArrowUp" ? -1 : 1);
      const heights: [number, number] = [
        this.pane(p[0]).getBoundingClientRect().height,
        this.pane(p[1]).getBoundingClientRect().height,
      ];
      const weights: [number, number] = [this.state[p[0]].weight, this.state[p[1]].weight];
      // jsdom (and a not yet laid out window) report 0 px: use the weights.
      const h: [number, number] = heights[0] + heights[1] > 0 ? heights : [weights[0] * 100, weights[1] * 100];
      setPair(p[0], p[1], nudgePair(weights, h, step));
      this.commit();
    });
    s.addEventListener("pointerdown", (e) => {
      const a = this.neighbour(s, -1);
      const b = this.neighbour(s, 1);
      if (!a || !b) return;
      e.preventDefault();
      const startY = e.clientY;
      const heights: [number, number] = [
        this.pane(a).getBoundingClientRect().height,
        this.pane(b).getBoundingClientRect().height,
      ];
      const weights: [number, number] = [this.state[a].weight, this.state[b].weight];
      s.classList.add("dragging");
      s.setPointerCapture?.(e.pointerId);
      let moved = false;
      const move = (ev: PointerEvent) => {
        if (ev.clientY === startY && !moved) return;
        moved = true;
        const w = resizePair(heights, weights, ev.clientY - startY);
        setPair(a, b, w);
        s.dataset.share = `${topShare(w)}% / ${100 - topShare(w)}%`;
      };
      const up = () => {
        s.classList.remove("dragging");
        delete s.dataset.share;
        s.removeEventListener("pointermove", move);
        s.removeEventListener("pointerup", up);
        // A click without dragging is not an adjustment.
        if (moved) this.commit();
      };
      s.addEventListener("pointermove", move);
      s.addEventListener("pointerup", up);
    });
    return s;
  }
}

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
  answer: { visible: true, collapsed: false, weight: 2 },
  code: { visible: true, collapsed: false, weight: 1.6 },
};

export const STORAGE_KEY = "paneLayout.v1";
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

/** Drives the panes inside `#panes` and the ▤ layout menu. */
export class PaneLayout {
  state: LayoutState;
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
  }

  private pane(id: PaneId): HTMLElement {
    return this.doc.querySelector<HTMLElement>(`.pane[data-pane="${id}"]`)!;
  }

  bind(): void {
    for (const id of PANES) {
      const pane = this.pane(id);
      pane.querySelector(".pane-collapse")?.addEventListener("click", () => this.toggleCollapsed(id));
      pane.querySelector(".pane-close")?.addEventListener("click", () => this.setVisible(id, false));
      // The whole title bar toggles the pane (its buttons keep their own job).
      pane.querySelector(".pane-head")?.addEventListener("click", (e) => {
        // Buttons (incl. ▾) and the tool area (e.g. "1/3") do their own job;
        // selecting the title text should not toggle either.
        if ((e.target as HTMLElement).closest("button, .pane-tools")) return;
        if (this.doc.getSelection()?.toString()) return;
        this.toggleCollapsed(id);
      });
    }
    const menu = this.doc.querySelector<HTMLElement>("#layout-menu")!;
    this.doc.querySelector("#btn-layout")?.addEventListener("click", (e) => {
      e.stopPropagation();
      menu.hidden = !menu.hidden;
      this.renderMenu();
    });
    menu.addEventListener("click", (e) => e.stopPropagation());
    this.doc.addEventListener("click", () => (menu.hidden = true));
    for (const box of menu.querySelectorAll<HTMLInputElement>("input[data-pane]")) {
      box.addEventListener("change", () => this.setVisible(box.dataset.pane as PaneId, box.checked));
    }
    menu.querySelector("#btn-layout-reset")?.addEventListener("click", () => this.reset());
    this.render();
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

  reset(): void {
    this.state = clone(DEFAULT_LAYOUT);
    this.commit();
    this.onChange();
  }

  private commit(): void {
    this.storage?.setItem(STORAGE_KEY, JSON.stringify(this.state));
    this.render();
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
    for (const box of this.doc.querySelectorAll<HTMLInputElement>("#layout-menu input[data-pane]")) {
      box.checked = this.state[box.dataset.pane as PaneId].visible;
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
    s.title = "拖曳調整高度";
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
      const move = (ev: PointerEvent) => {
        const [wa, wb] = resizePair(heights, weights, ev.clientY - startY);
        this.state[a].weight = wa;
        this.state[b].weight = wb;
        this.pane(a).style.flex = `${wa} 1 0px`;
        this.pane(b).style.flex = `${wb} 1 0px`;
      };
      const up = () => {
        s.classList.remove("dragging");
        s.removeEventListener("pointermove", move);
        s.removeEventListener("pointerup", up);
        this.storage?.setItem(STORAGE_KEY, JSON.stringify(this.state));
      };
      s.addEventListener("pointermove", move);
      s.addEventListener("pointerup", up);
    });
    return s;
  }
}

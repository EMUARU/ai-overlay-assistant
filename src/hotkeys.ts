// Hotkey names, defaults and checks for the settings page (UX §9.2a).
// Mirrors overlay-core settings.rs (`Hotkeys::default`, scopes) and
// src-tauri/src/hotkeys.rs (`label`).

import type { HotkeyAction, Hotkeys, Settings } from "./types";

/** Display order and names (keep in step with `label()` in src-tauri/src/hotkeys.rs). */
export const HOTKEY_LABELS: Record<HotkeyAction, string> = {
  assist: "回答",
  summary: "摘要",
  followup: "反問",
  scrollUp: "回答往上捲",
  scrollDown: "回答往下捲",
  prevAnswer: "上一則回答",
  nextAnswer: "下一則回答",
  toggleTranscript: "逐字稿展開 / 收回",
  toggleClickThrough: "滑鼠穿透",
  clearSession: "清除",
  moveUp: "視窗往上移",
  moveDown: "視窗往下移",
  moveLeft: "視窗往左移",
  moveRight: "視窗往右移",
  toggleListening: "開始 / 停止聆聽",
  toggleOverlay: "顯示 / 隱藏視窗",
  toggleStealth: "隱身開 / 關",
  shorter: "上一個回答改短",
  longer: "上一個回答展開",
};

/** Same as `Hotkeys::default()` in settings.rs. */
export const DEFAULT_HOTKEYS: Hotkeys = {
  assist: "Ctrl+Shift+Alt+Enter",
  summary: "Ctrl+Shift+Alt+S",
  followup: "Ctrl+Shift+Alt+Q",
  scrollUp: "Ctrl+Shift+Alt+PageUp",
  scrollDown: "Ctrl+Shift+Alt+PageDown",
  prevAnswer: "Ctrl+Shift+Alt+Comma",
  nextAnswer: "Ctrl+Shift+Alt+Period",
  toggleTranscript: "Ctrl+Shift+Alt+D",
  toggleClickThrough: "Ctrl+Shift+Alt+X",
  clearSession: "Ctrl+Shift+Alt+Backspace",
  moveUp: "Ctrl+Shift+Alt+ArrowUp",
  moveDown: "Ctrl+Shift+Alt+ArrowDown",
  moveLeft: "Ctrl+Shift+Alt+ArrowLeft",
  moveRight: "Ctrl+Shift+Alt+ArrowRight",
  toggleListening: "Ctrl+Shift+Alt+A",
  toggleOverlay: "Ctrl+Shift+Alt+H",
  toggleStealth: "Ctrl+Shift+Alt+P",
  shorter: "Ctrl+Shift+Alt+Minus",
  longer: "Ctrl+Shift+Alt+Equal",
};

/** Always registered by default; the rest only while listening (`listening_only_by_default`). */
const ALWAYS_ON: readonly HotkeyAction[] = ["toggleListening", "toggleOverlay", "toggleStealth"];

export function listeningOnly(s: Pick<Settings, "hotkeysListeningOnly">, action: HotkeyAction): boolean {
  if (action === "toggleListening") return false; // otherwise listening could never start by key
  return s.hotkeysListeningOnly?.[action] ?? !ALWAYS_ON.includes(action);
}

/** Same folding as `normalize_hotkey` in settings.rs. */
export function normalizeHotkey(combo: string): string {
  const mods: string[] = [];
  let key = "";
  for (const raw of combo.split("+").map((p) => p.trim()).filter(Boolean)) {
    const p = raw.toLowerCase();
    if (["ctrl", "control", "commandorcontrol", "cmdorctrl"].includes(p)) mods.push("ctrl");
    else if (p === "shift") mods.push("shift");
    else if (p === "alt" || p === "option") mods.push("alt");
    else if (["super", "win", "meta", "cmd", "command"].includes(p)) mods.push("super");
    else key = p.replace(/^arrow/, "");
  }
  return [...[...new Set(mods)].sort(), key].join("+");
}

/**
 * Known default shortcuts of tools used in meetings and coding interviews
 * (UX §9.2a check table, §5.1). A match is allowed but flagged.
 */
const KNOWN_CONFLICTS: [string, string][] = [
  ["Ctrl+Shift+Alt+L", "VS Code（Open quick chat）"],
  ["Ctrl+Shift+Alt+J", "JetBrains IDE"],
  ["Ctrl+Shift+Alt+T", "JetBrains IDE"],
  ["Ctrl+Shift+Alt+V", "JetBrains IDE"],
  ["Ctrl+Shift+Alt+C", "JetBrains IDE"],
  ["Ctrl+Shift+Alt+N", "JetBrains IDE"],
  ["Ctrl+Shift+Alt+I", "JetBrains IDE"],
  ["Ctrl+Shift+Alt+Insert", "JetBrains IDE"],
  ["Ctrl+Shift+Alt+F8", "JetBrains IDE"],
  ["Ctrl+Shift+Alt+ArrowUp", "JetBrains IDE、Teams"],
  ["Ctrl+Shift+Alt+ArrowDown", "JetBrains IDE、Teams"],
  ["Ctrl+Shift+Alt+ArrowLeft", "JetBrains IDE"],
  ["Ctrl+Shift+Alt+ArrowRight", "JetBrains IDE"],
  ["Ctrl+Shift+Alt+R", "Teams"],
  ["Ctrl+Shift+Alt+1", "Teams"],
  ["Ctrl+Shift+Enter", "VS Code（在上方插入一行）"],
  ["Ctrl+Shift+L", "VS Code"],
  ["Ctrl+Shift+H", "VS Code"],
  ["Ctrl+Shift+X", "VS Code"],
  ["Ctrl+Backslash", "VS Code（分割編輯器）"],
  ["Ctrl+Shift+R", "瀏覽器（重新整理，Meet、網頁版 Teams）"],
  ["Ctrl+Alt+ArrowLeft", "JetBrains IDE"],
  ["Ctrl+Alt+ArrowRight", "JetBrains IDE"],
  ["Ctrl+Alt+S", "JetBrains IDE"],
  ["Ctrl+Alt+F", "JetBrains IDE"],
  ["Ctrl+Alt+T", "JetBrains IDE"],
];

export interface HotkeyCheck {
  /** Another action of this app uses the same keys (red; saving is refused). */
  duplicateOf?: HotkeyAction;
  /** A known shortcut of another tool (yellow; allowed). */
  conflictWith?: string;
}

/** Live checks for the settings page. */
export function checkHotkeys(hotkeys: Hotkeys): Partial<Record<HotkeyAction, HotkeyCheck>> {
  const out: Partial<Record<HotkeyAction, HotkeyCheck>> = {};
  const actions = Object.keys(HOTKEY_LABELS) as HotkeyAction[];
  for (const a of actions) {
    const norm = normalizeHotkey(hotkeys[a] ?? "");
    if (!norm.replace(/\+$/, "")) continue;
    const check: HotkeyCheck = {};
    const dup = actions.find((b) => b !== a && normalizeHotkey(hotkeys[b] ?? "") === norm);
    if (dup) check.duplicateOf = dup;
    const conflict = KNOWN_CONFLICTS.find(([c]) => normalizeHotkey(c) === norm);
    if (conflict) check.conflictWith = conflict[1];
    if (check.duplicateOf || check.conflictWith) out[a] = check;
  }
  return out;
}

/** "Ctrl+Shift+Alt+Comma" → "Ctrl+Shift+Alt+," for tooltips. */
export function displayHotkey(combo: string): string {
  return combo
    .replace(/Comma$/, ",")
    .replace(/Period$/, ".")
    .replace(/Minus$/, "-")
    .replace(/Equal$/, "=")
    .replace(/Arrow(Up|Down|Left|Right)$/, (_, d: string) => ({ Up: "↑", Down: "↓", Left: "←", Right: "→" })[d] ?? d);
}

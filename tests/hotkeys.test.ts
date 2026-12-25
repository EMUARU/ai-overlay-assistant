import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { checkHotkeys, DEFAULT_HOTKEYS, displayHotkey, HOTKEY_LABELS, listeningOnly, normalizeHotkey } from "../src/hotkeys";

const rust = (p: string) => readFileSync(resolve(__dirname, "..", p), "utf8");
const snake = (s: string) => s.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);

describe("hotkeys mirror the backend", () => {
  it("defaults equal Hotkeys::default() in settings.rs", () => {
    const src = rust("src-tauri/crates/overlay-core/src/settings.rs");
    const body = src.slice(src.indexOf("impl Default for Hotkeys"));
    for (const [action, combo] of Object.entries(DEFAULT_HOTKEYS)) {
      expect(body, action).toContain(`${snake(action)}: "${combo}".into()`);
    }
    expect(Object.keys(DEFAULT_HOTKEYS)).toHaveLength(20);
  });

  it("labels equal HotkeyAction::label in settings.rs", () => {
    const src = rust("src-tauri/crates/overlay-core/src/settings.rs");
    for (const [action, label] of Object.entries(HOTKEY_LABELS)) {
      const variant = action[0].toUpperCase() + action.slice(1);
      expect(src, action).toContain(`HotkeyAction::${variant} => "${label}"`);
    }
  });

  it("the defaults are all Ctrl+Shift+Alt and do not repeat (UX §9.2a)", () => {
    const combos = Object.values(DEFAULT_HOTKEYS);
    expect(combos.every((c) => c.startsWith("Ctrl+Shift+Alt+"))).toBe(true);
    expect(new Set(combos.map(normalizeHotkey)).size).toBe(combos.length);
  });
});

describe("listeningOnly", () => {
  it("only 開始 / 停止聆聽, 顯示 / 隱藏 and 隱身 are always on by default", () => {
    const always = (Object.keys(DEFAULT_HOTKEYS) as (keyof typeof DEFAULT_HOTKEYS)[]).filter(
      (a) => !listeningOnly({ hotkeysListeningOnly: {} }, a),
    );
    expect(always.sort()).toEqual(["toggleListening", "toggleOverlay", "toggleStealth"]);
  });

  it("the user's choice wins, except that 開始 / 停止聆聽 stays always on", () => {
    const s = { hotkeysListeningOnly: { assist: false, toggleStealth: true, toggleListening: true } };
    expect(listeningOnly(s, "assist")).toBe(false);
    expect(listeningOnly(s, "toggleStealth")).toBe(true);
    expect(listeningOnly(s, "toggleListening")).toBe(false);
  });
});

describe("checkHotkeys", () => {
  it("flags duplicates both ways, however they are written", () => {
    const c = checkHotkeys({ ...DEFAULT_HOTKEYS, summary: "alt+ctrl+shift+q" });
    expect(c.summary?.duplicateOf).toBe("followup");
    expect(c.followup?.duplicateOf).toBe("summary");
  });

  it("flags known conflicts from the checked keymaps", () => {
    expect(checkHotkeys({ ...DEFAULT_HOTKEYS, assist: "Ctrl+Shift+Enter" }).assist?.conflictWith).toContain("VS Code");
    expect(checkHotkeys({ ...DEFAULT_HOTKEYS, assist: "Ctrl+Shift+R" }).assist?.conflictWith).toContain("瀏覽器");
    expect(checkHotkeys({ ...DEFAULT_HOTKEYS, assist: "Ctrl+Shift+Alt+R" }).assist?.conflictWith).toContain("Teams");
    // The defaults themselves: only the window-move arrows are known conflicts.
    const flagged = Object.keys(checkHotkeys(DEFAULT_HOTKEYS)).sort();
    expect(flagged).toEqual(["moveDown", "moveLeft", "moveRight", "moveUp"]);
  });
});

describe("displayHotkey", () => {
  it("shows punctuation and arrows as keycaps", () => {
    expect(displayHotkey("Ctrl+Shift+Alt+Comma")).toBe("Ctrl+Shift+Alt+,");
    expect(displayHotkey("Ctrl+Shift+Alt+Period")).toBe("Ctrl+Shift+Alt+.");
    expect(displayHotkey("Ctrl+Shift+Alt+ArrowUp")).toBe("Ctrl+Shift+Alt+↑");
  });

  it("writes any combo the same way, however it was typed", () => {
    expect(displayHotkey("alt+control+shift+KeyQ")).toBe("Ctrl+Shift+Alt+Q");
    expect(displayHotkey("Super+Digit1")).toBe("Win+1");
    expect(displayHotkey("Ctrl+Backslash")).toBe("Ctrl+\\");
    expect(displayHotkey("Ctrl+NumpadAdd")).toBe("Ctrl+數字鍵盤 +");
    expect(displayHotkey("Ctrl+Numpad7")).toBe("Ctrl+數字鍵盤 7");
    expect(displayHotkey("F9")).toBe("F9");
    expect(displayHotkey("Ctrl+Shift+Alt+PageUp")).toBe("Ctrl+Shift+Alt+PageUp");
  });
});

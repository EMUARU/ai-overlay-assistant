// Shared App test harness: the real index.html, a fake backend and an
// assistant whose fetch streams the given chunks.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { vi } from "vitest";
import type { Backend } from "../src/api";
import { App } from "../src/app";
import { AutoAnswerer } from "../src/autoAnswer";
import { Assistant } from "../src/llm";
import { fakeFetch, sseResponse, streamBody } from "./helpers";

const html = readFileSync(resolve(__dirname, "../index.html"), "utf8");
const body = html.slice(html.indexOf("<body>") + 6, html.indexOf("</body>"));

import { TEST_SETTINGS } from "./settings";

/** Set up already, so the wizard does not open in tests about other things. */
export const defaults = { ...TEST_SETTINGS, setupCompleted: true };

export function fakeBackend(overrides: Partial<Backend> = {}) {
  const handlers = new Map<string, (p: unknown) => void>();
  const backend: Backend = {
    getSettings: vi.fn(async () => structuredClone(defaults)),
    saveSettings: vi.fn(async () => {}),
    secretStatus: vi.fn(async () => ({ anthropic: "missing" as const, deepgram: "stored" as const, proxy: "missing" as const })),
    setSecret: vi.fn(async () => ({ anthropic: "stored" as const, deepgram: "stored" as const, proxy: "missing" as const })),
    getAnthropicKey: vi.fn(async () => "sk-ant-test"),
    captureScreen: vi.fn(async () => ({ mediaType: "image/jpeg" as const, data: "SU1H", width: 4, height: 3 })),
    monitors: vi.fn(async () => [
      { id: "D1|A", label: "螢幕 1：A（1920×1080，主螢幕）" },
      { id: "D2|B", label: "螢幕 2：B（2560×1440）" },
    ]),
    audioDevices: vi.fn(async () => ({
      outputs: ["喇叭 (Realtek)", "耳機 (USB)"],
      inputs: ["麥克風 (USB)"],
      defaultOutput: "喇叭 (Realtek)",
      defaultInput: "麥克風 (USB)",
    })),
    startListening: vi.fn(async () => {}),
    stopListening: vi.fn(async () => {}),
    startLevelTest: vi.fn(async () => {}),
    stopLevelTest: vi.fn(async () => {}),
    detectGpu: vi.fn(async () => null),
    extractDocument: vi.fn(async () => ({ text: "後端工程師，五年 Rust 經驗", pages: 1, truncated: false })),
    knowledgeList: vi.fn(async () => []),
    knowledgeAdd: vi.fn(async (name: string, bytes: Uint8Array) => ({ id: "0", name, size: bytes.length, passages: 1, truncated: false })),
    knowledgeSearch: vi.fn(async () => []),
    knowledgeRemove: vi.fn(async () => {}),
    answersList: vi.fn(async () => []),
    answersSave: vi.fn(async () => ({ id: "0", replaced: false })),
    answersRemove: vi.fn(async () => {}),
    answersSearch: vi.fn(async () => []),
    practiceLoad: vi.fn(async () => null),
    practiceSave: vi.fn(async () => {}),
    recoveryLoad: vi.fn(async () => ({ meeting: null, damaged: false })),
    recoverySave: vi.fn(async () => {}),
    recoveryDecided: vi.fn(async () => {}),
    logError: vi.fn(async () => {}),
    exportDiagnostics: vi.fn(async () => "C:\\Users\\me\\Downloads\\ai-overlay-diagnostics.zip"),
    setHotkeysSuspended: vi.fn(async () => {}),
    uiState: vi.fn(async () => ({ listening: false, clickThrough: false, settingsBackup: null })),
    setClickThrough: vi.fn(async () => {}),
    whisperModels: vi.fn(async () => [
      { id: "small" as const, file: "ggml-small.bin", size: 1, sha256: "x", label: "small", installed: true },
      { id: "base" as const, file: "ggml-base.bin", size: 1, sha256: "x", label: "base", installed: false },
    ]),
    downloadModel: vi.fn(async () => {}),
    cancelDownload: vi.fn(async () => {}),
    hideOverlay: vi.fn(async () => {}),
    setCompact: vi.fn(async () => {}),
    toggleMaximize: vi.fn(async () => true),
    quitApp: vi.fn(async () => {}),
    startResize: vi.fn(async () => {}),
    resetWindow: vi.fn(async () => {}),
    appVersion: vi.fn(async () => "0.2.0"),
    frontendReady: vi.fn(async () => {}),
    on: vi.fn(async (event: string, h: (p: never) => void) => {
      handlers.set(event, h as (p: unknown) => void);
      return () => handlers.delete(event);
    }),
    ...overrides,
  };
  const emit = (event: string, payload: unknown) => handlers.get(event)?.(payload);
  return { backend, emit };
}

export async function setup(overrides: Partial<Backend> = {}, chunks = ["**建議**：先談專案經驗"]) {
  document.body.innerHTML = body;
  const { backend, emit } = fakeBackend(overrides);
  const f = fakeFetch(() => sseResponse(streamBody(chunks)));
  /** Model lookups (key test, connection warm-up #67), kept apart from the answers. */
  const lookups = fakeFetch(() => new Response("{}", { status: 200, headers: { "content-type": "application/json" } }));
  const route: typeof fetch = (input, init) =>
    (String(input).includes("/v1/models/") ? lookups : f).fetch(input, init);
  const assistant = new Assistant({ getApiKey: () => backend.getAnthropicKey(), fetch: route });
  const copied: string[] = [];
  const app = new App(document, {
    backend,
    assistant,
    schedule: (fn) => fn(),
    // Zero delay so the auto-answer fires on the next tick in tests.
    autoAnswerer: (onTrigger) => new AutoAnswerer({ delayMs: 0, cooldownMs: 0, onTrigger }),
    copyText: async (t) => {
      copied.push(t);
    },
  });
  await app.init();
  app.auto.setDelay(0);
  return { app, assistant, backend, emit, requests: f.requests, lookups: lookups.requests, copied };
}


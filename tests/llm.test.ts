import { describe, expect, it } from "vitest";
import { Assistant, AssistantError, MAX_MEMORY_TURNS, RECENT_TURNS } from "../src/llm";
import type { Settings } from "../src/types";
import { errorResponse, fakeFetch, sseResponse, streamBody } from "./helpers";

const settings: Settings = {
  sttEngine: "deepgram",
  sttLanguage: "zh-TW",
  deepgramModel: "nova-3",
  whisperModel: "small",
  whisperGpu: true,
  micGain: 1,
  micSensitivity: 5,
  systemGain: 1,
  systemSensitivity: 5,
  captureMic: false,
  llmModel: "claude-opus-5-5",
  llmEffort: "low",
  transcriptContextChars: 6000,
  userContext: "應徵後端工程師",
  answerLanguage: "繁體中文",
  autoAnswer: true,
  autoAnswerDelayMs: 1200,
  autoAnswerSecondOpinion: false,
  showSources: false,
  translate: false,
  translateTo: "zh-TW",
  captureMonitor: "",
  wakeWord: "",
  theme: "dark",
  logLevel: "info",
  userNames: "",
  opacity: 0.85,
  fontSize: 13,
  transcriptFontSize: 12,
  proxy: "",
  anthropicWorkspaceId: "",
  outputDevice: "",
  inputDevice: "",
  promptPreset: "interview",
  customPrompt: "",
  stealth: true,
  hideTrayInStealth: true,
  compactMode: false,
  setupCompleted: false,
  hotkeys: {} as Settings["hotkeys"],
  hotkeysListeningOnly: {},
  hotkeyScheme: 3,
  modeOverrides: {},
};

const shot = { mediaType: "image/jpeg" as const, data: "QUJD", width: 10, height: 10 };

function make(responder: Parameters<typeof fakeFetch>[0], key: string | null = "sk-ant-test") {
  const f = fakeFetch(responder);
  const assistant = new Assistant({ getApiKey: async () => key, fetch: f.fetch });
  return { assistant, requests: f.requests };
}

describe("Assistant", () => {
  it("streams text and sends the expected request", async () => {
    const { assistant, requests } = make(() => sseResponse(streamBody(["你好", "，我是", "助理"])));
    const deltas: string[] = [];
    const result = await assistant.ask(
      { mode: "assist", transcript: "對方：請自我介紹", screenshot: shot },
      settings,
      { onText: (d) => deltas.push(d) },
    );
    expect(deltas).toEqual(["你好", "，我是", "助理"]);
    expect(result).toEqual({ text: "你好，我是助理", notice: undefined });

    const req = requests[0];
    expect(req.url).toContain("/v1/messages");
    // SDK 1.x sends the key as a bearer token; older versions used x-api-key.
    expect(req.headers["authorization"] ?? req.headers["x-api-key"]).toContain("sk-ant-test");
    expect(req.headers["anthropic-dangerous-direct-browser-access"]).toBe("true");
    expect(req.headers["anthropic-beta"]).toContain("server-side-fallback-2026-07-01");
    expect(req.headers["anthropic-workspace-id"]).toBeUndefined();
    expect(req.body.model).toBe("claude-opus-5-5");
    expect(req.body.stream).toBe(true);
    expect(req.body.max_tokens).toBe(16000);
    expect(req.body.output_config).toEqual({ effort: "low" });
    expect(req.body.fallbacks).toBe("default");
    expect(req.body.thinking).toBeUndefined();
    expect(req.body.system[0].cache_control).toEqual({ type: "ephemeral" });
    expect(req.body.system[0].text).toContain("應徵後端工程師");
    const content = req.body.messages[0].content;
    expect(content[0].type).toBe("image");
    expect(content[1].text).toContain("對方：請自我介紹");
  });

  it("keeps text-only history for follow-ups", async () => {
    let n = 0;
    const { assistant, requests } = make(() => sseResponse(streamBody([`答案${++n}`])));
    await assistant.ask({ mode: "assist", transcript: "t1", screenshot: shot }, settings, { onText: () => {} });
    await assistant.ask({ mode: "ask", question: "再詳細一點", transcript: "t2" }, settings, { onText: () => {} });
    const msgs = requests[1].body.messages;
    expect(msgs).toHaveLength(3);
    expect(msgs[0]).toEqual({ role: "user", content: "［回答］（附截圖）" });
    expect(msgs[1]).toEqual({ role: "assistant", content: "答案1" });
    expect(msgs[2].content[0].text).toContain("再詳細一點");
    expect(JSON.stringify(msgs.slice(0, 2))).not.toContain("QUJD");
    expect(assistant.turns).toBe(2);
  });

  it("whole-session memory: the newest turns verbatim, older ones as a digest (#15)", async () => {
    let n = 0;
    const { assistant, requests } = make(() => sseResponse(streamBody([`**答案${++n}：用雜湊表。**\n- 細節`])));
    const total = RECENT_TURNS + 3;
    for (let i = 0; i < total; i++) {
      await assistant.ask({ mode: "assist", asked: `問題${i}？`, transcript: "" }, settings, { onText: () => {} });
    }
    expect(assistant.turns).toBe(total);
    await assistant.ask({ mode: "ask", question: "剛剛第一題你怎麼答的？", transcript: "" }, settings, { onText: () => {} });
    const msgs = requests.at(-1)!.body.messages;
    // RECENT_TURNS pairs, then the new turn.
    expect(msgs).toHaveLength(RECENT_TURNS * 2 + 1);
    expect(msgs[0]).toEqual({ role: "user", content: `［回答］對方：問題${total - RECENT_TURNS}？` });
    const now = msgs.at(-1).content.at(-1).text as string;
    expect(now).toContain("<earlier_answers>");
    expect(now).toContain("問：［回答］對方：問題0？");
    expect(now).toContain("答：答案1：用雜湊表。");
    expect(now).not.toContain(`問題${total - RECENT_TURNS}？`); // verbatim turns are not repeated in the digest
    expect(now.indexOf("<earlier_answers>")).toBeLessThan(now.indexOf("<transcript>"));
  });

  it("no digest while every turn fits verbatim; memory is capped and cleared", async () => {
    const { assistant, requests } = make(() => sseResponse(streamBody(["ok"])));
    for (let i = 0; i < RECENT_TURNS; i++) {
      await assistant.ask({ mode: "ask", question: `q${i}`, transcript: "" }, settings, { onText: () => {} });
    }
    expect(requests.at(-1)!.body.messages.at(-1).content.at(-1).text).not.toContain("<earlier_answers>");
    for (let i = 0; i < MAX_MEMORY_TURNS; i++) {
      await assistant.ask({ mode: "ask", question: `r${i}`, transcript: "" }, settings, { onText: () => {} });
    }
    expect(assistant.turns).toBe(MAX_MEMORY_TURNS);
    const snap = assistant.snapshot();
    assistant.clear();
    expect(assistant.turns).toBe(0);
    await assistant.ask({ mode: "ask", question: "after", transcript: "" }, settings, { onText: () => {} });
    expect(JSON.stringify(requests.at(-1)!.body.messages)).not.toContain("r0");
    assistant.restore(snap);
    expect(assistant.turns).toBe(MAX_MEMORY_TURNS);
  });

  it("does not request fallbacks for Haiku", async () => {
    const { assistant, requests } = make(() => sseResponse(streamBody(["ok"], "end_turn", "claude-haiku-5-5")));
    await assistant.ask({ mode: "ask", question: "q", transcript: "" }, { ...settings, llmModel: "claude-haiku-5-5" }, {
      onText: () => {},
    });
    expect(requests[0].body.fallbacks).toBeUndefined();
    expect(requests[0].headers["anthropic-beta"] ?? "").not.toContain("server-side-fallback");
    expect(requests[0].body.model).toBe("claude-haiku-5-5");
  });

  it("reports refusals and truncation", async () => {
    const refused = make(() => sseResponse(streamBody([], "refusal")));
    const r1 = await refused.assistant.ask({ mode: "ask", question: "q", transcript: "" }, settings, { onText: () => {} });
    expect(r1?.notice).toContain("拒絕");
    expect(refused.assistant.turns).toBe(0);

    const cut = make(() => sseResponse(streamBody(["很長"], "max_tokens")));
    const r2 = await cut.assistant.ask({ mode: "ask", question: "q", transcript: "" }, settings, { onText: () => {} });
    expect(r2).toEqual({ text: "很長", notice: "回答太長，已被截斷。" });
  });

  it("accepts personal keys (sk-ant-usr-) and sends the workspace header when set", async () => {
    const { assistant, requests } = make(() => sseResponse(streamBody(["ok"])), "sk-ant-usr-abc123");
    const result = await assistant.ask(
      { mode: "ask", question: "q", transcript: "" },
      { ...settings, anthropicWorkspaceId: "wrkspc_01AbCdEfGh" },
      { onText: () => {} },
    );
    expect(result?.text).toBe("ok");
    const h = requests[0].headers;
    expect(h["authorization"] ?? h["x-api-key"]).toContain("sk-ant-usr-abc123");
    expect(h["anthropic-workspace-id"]).toBe("wrkspc_01AbCdEfGh");
  });

  it("explains the missing workspace for an organization-scoped key", async () => {
    const { assistant } = make(() => {
      const r = errorResponse(
        400,
        "invalid_request_error",
        "This API key is not scoped to a workspace, so this request must include the anthropic-workspace-id header",
      );
      r.headers.set("x-should-retry", "false");
      return r;
    });
    const err = await assistant
      .ask({ mode: "ask", question: "q", transcript: "" }, settings, { onText: () => {} })
      .catch((e) => e);
    expect(err.message).toMatch(/Workspace ID/);
  });

  it("explains a missing key without calling the API", async () => {
    const { assistant, requests } = make(() => sseResponse(streamBody(["x"])), null);
    await expect(assistant.ask({ mode: "ask", question: "q", transcript: "" }, settings, { onText: () => {} }))
      .rejects.toThrow(/尚未設定 Anthropic 金鑰/);
    expect(requests).toHaveLength(0);
  });

  it.each([
    [401, "authentication_error", /金鑰無效/],
    [403, "permission_error", /沒有使用此模型的權限/],
    [429, "rate_limit_error", /額度/],
    [400, "invalid_request_error", /請求被拒絕/],
    [529, "overloaded_error", /繁忙/],
  ])("maps HTTP %i to a helpful message", async (status, type, pattern) => {
    const { assistant } = make(() => {
      const r = errorResponse(status, type, "boom");
      r.headers.set("x-should-retry", "false");
      return r;
    });
    const err = await assistant
      .ask({ mode: "ask", question: "q", transcript: "" }, settings, { onText: () => {} })
      .catch((e) => e);
    expect(err).toBeInstanceOf(AssistantError);
    expect(err.message).toMatch(pattern);
  });

  it("a new question cancels the previous answer", async () => {
    let call = 0;
    const { assistant } = make((req) => {
      call++;
      if (call === 1) {
        // Hang until aborted, like a slow network.
        return new Promise<Response>((_, reject) => {
          req.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
        });
      }
      return sseResponse(streamBody(["second"]));
    });
    const first = assistant.ask({ mode: "ask", question: "1", transcript: "" }, settings, { onText: () => {} });
    await new Promise((r) => setTimeout(r, 20));
    const second = assistant.ask({ mode: "ask", question: "2", transcript: "" }, settings, { onText: () => {} });
    await expect(first).resolves.toBeNull();
    await expect(second).resolves.toEqual({ text: "second", notice: undefined });
    expect(assistant.busy).toBe(false);
  });

  it("abort() resolves the running answer with null", async () => {
    const { assistant } = make(
      (req) =>
        new Promise<Response>((_, reject) => {
          req.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
        }),
    );
    const p = assistant.ask({ mode: "ask", question: "1", transcript: "" }, settings, { onText: () => {} });
    await new Promise((r) => setTimeout(r, 20));
    assistant.abort();
    await expect(p).resolves.toBeNull();
  });
});

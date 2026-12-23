import Anthropic from "@anthropic-ai/sdk";
import { bilingualRule, buildSecondOpinion, buildSystemPrompt, buildUserContent, earlierTranscriptMessages, historyText, lengthRule, memoryDigest, type MemoryTurn, type SecondOpinionInput, type TurnInput } from "./prompt";
import { buildExplanation, type TermInput } from "./glossary";
import { splitSources } from "./sources";
import { buildTranslation, readTranslation, TRANSLATE_TIMEOUT_MS, type TranslateInput } from "./translate";
import type { Mode, Settings } from "./types";
import { UsageMeter } from "./usage";

/** Small, fast model: yes/no check of an unsure question (#69, ADR 0013), live translation (#20, ADR 0015), terms (#21). */
export const SMALL_MODEL = "claude-haiku-5-5";
/** Later than this, the rules decide: the other side is waiting. */
export const SECOND_OPINION_TIMEOUT_MS = 1200;

const EXPLAIN_TIMEOUT_MS = 15_000;

/** An idle connection is opened again after this long (#67). */
export const WARM_INTERVAL_MS = 60_000;

/** The newest question/answer pairs sent word for word (#15). */
export const RECENT_TURNS = 4;
/** Pairs kept for the whole session; older ones go into the digest, then drop off. */
export const MAX_MEMORY_TURNS = 60;

/** Models that support the server-side refusal fallback. */
const FALLBACK_MODELS = new Set(["claude-opus-5-5", "claude-sonnet-5-5"]);
const FALLBACK_BETA = "server-side-fallback-2026-07-01";

export interface AnswerSink {
  onText(delta: string): void;
}

export interface AnswerResult {
  text: string;
  /** Present when the answer is incomplete or replaced. */
  notice?: string;
  /** Numbers of the knowledge base passages used, when asked for (#53). */
  sources?: number[];
}

export class AssistantError extends Error {}

/** Organization-scoped keys must name a workspace on every request. */
function workspaceOptions(settings: Settings): { headers?: Record<string, string> } {
  return settings.anthropicWorkspaceId ? { headers: { "anthropic-workspace-id": settings.anthropicWorkspaceId } } : {};
}

/** Nobody waits mid-sentence for the report (#18), so it gets some thought even when answers are set to be fast. */
export function effortFor(settings: Pick<Settings, "llmEffort">, mode: Mode): Settings["llmEffort"] {
  return mode === "report" && settings.llmEffort === "low" ? "medium" : settings.llmEffort;
}

export interface AssistantOptions {
  getApiKey: () => Promise<string | null>;
  /** Injected in tests. */
  fetch?: typeof fetch;
  now?: () => number;
}

/** Map SDK errors to messages a user can act on. */
export function describeError(err: unknown): string {
  if (err instanceof AssistantError) return err.message;
  if (err instanceof Anthropic.AuthenticationError) return "Anthropic 金鑰無效，請到設定重新輸入。";
  if (err instanceof Anthropic.PermissionDeniedError) return "這把 Anthropic 金鑰沒有使用此模型的權限。";
  if (err instanceof Anthropic.RateLimitError) return "請求太頻繁或額度不足，請稍後再試，或到 Anthropic Console 檢查額度。";
  if (err instanceof Anthropic.BadRequestError) {
    if (err.message.includes("anthropic-workspace-id")) {
      return "這把金鑰的範圍是整個組織，請到設定填入 Anthropic Workspace ID（Console → Settings → Workspaces 的 ID 欄），或改建立只限一個 workspace 的金鑰。";
    }
    return `請求被拒絕：${err.message}`;
  }
  if (err instanceof Anthropic.NotFoundError && err.message.includes("Workspace")) {
    return "找不到這個 Workspace，或這把金鑰不能用在它上面，請檢查設定裡的 Workspace ID。";
  }
  if (err instanceof Anthropic.InternalServerError) return "Claude 服務暫時繁忙，請再試一次。";
  if (err instanceof Anthropic.APIConnectionError) return "無法連線到 Claude，請檢查網路。";
  if (err instanceof Anthropic.APIError) return `Claude API 錯誤（${err.status ?? "?"}）：${err.message}`;
  return `發生錯誤：${err instanceof Error ? err.message : String(err)}`;
}

/**
 * One conversation with Claude for the current meeting. Streams answers,
 * keeps short history for follow-ups, and cancels the previous answer when a
 * new one starts.
 */
export class Assistant {
  /** Every finished turn this session (until cleared), oldest first. */
  private history: MemoryTurn[] = [];
  private controller: AbortController | null = null;
  private client: Anthropic | null = null;
  private clientKey: string | null = null;

  /** Tokens and estimated cost, for the diagnostics panel (#67). */
  readonly usage: UsageMeter;
  private readonly now: () => number;
  /** When the connection to Anthropic was last used. */
  private lastContact = Number.NEGATIVE_INFINITY;

  constructor(private readonly opts: AssistantOptions) {
    this.now = opts.now ?? (() => Date.now());
    this.usage = new UsageMeter(this.now);
  }

  get busy(): boolean {
    return this.controller !== null;
  }

  get turns(): number {
    return this.history.length;
  }

  abort(): void {
    this.controller?.abort();
    this.controller = null;
  }

  clear(): void {
    this.abort();
    this.history = [];
  }

  /**
   * A new meeting starts: a report of the last one would go out in full with
   * every live answer. Until then it stays, for follow-ups in the text box.
   */
  dropReports(): void {
    this.history = this.history.filter((t) => !t.report);
  }

  /** History, for undoing a clear. */
  snapshot(): MemoryTurn[] {
    return [...this.history];
  }

  /** Put cleared history back before any turns since. */
  restore(history: readonly MemoryTurn[]): void {
    this.history = [...history, ...this.history].slice(-MAX_MEMORY_TURNS);
  }

  /** Messages for the next request: a digest of older turns, the newest ones verbatim. */
  private conversation(turn: TurnInput): Anthropic.Beta.BetaMessageParam[] {
    const history = turn.standalone ? [] : this.history;
    const split = Math.max(0, history.length - RECENT_TURNS);
    const recent = history.slice(split).flatMap((t): Anthropic.Beta.BetaMessageParam[] => [
      { role: "user", content: t.user },
      { role: "assistant", content: t.answer },
    ]);
    return [...earlierTranscriptMessages(turn.earlier), ...recent, { role: "user", content: buildUserContent(turn, memoryDigest(history.slice(0, split))) }];
  }

  private newClient(key: string): Anthropic {
    return new Anthropic({
      apiKey: key,
      // The key belongs to the user and stays on their own machine; the
      // webview is the app's own UI, not a public website.
      dangerouslyAllowBrowser: true,
      fetch: this.opts.fetch,
      maxRetries: 2,
    });
  }

  private async getClient(): Promise<Anthropic> {
    const key = await this.opts.getApiKey();
    if (!key) throw new AssistantError("尚未設定 Anthropic 金鑰，請到設定輸入。");
    if (!this.client || this.clientKey !== key) {
      this.client = this.newClient(key);
      this.clientKey = key;
    }
    return this.client;
  }

  /**
   * Open the connection to Anthropic before the first answer needs it (#67),
   * so that answer does not wait for DNS, TCP and TLS. Looks up the selected
   * model: no tokens, no cost. Does nothing when the connection was used
   * lately; failures are ignored, the real request reports them.
   */
  async warm(settings: Settings): Promise<void> {
    if (this.busy || this.now() - this.lastContact < WARM_INTERVAL_MS) return;
    this.lastContact = this.now();
    try {
      const client = await this.getClient();
      await client.models.retrieve(settings.llmModel, null, { ...workspaceOptions(settings), maxRetries: 0, timeout: 10_000 });
    } catch {
      // No key yet, or offline.
    }
  }

  /**
   * Should this speech be answered now? For questions the auto-answer rules
   * are unsure about (#69). Sends only the lines in `input`, never a
   * screenshot or the background text, and leaves a running answer alone.
   * `null` when there is no clear reply in time.
   */
  async secondOpinion(input: SecondOpinionInput, settings: Settings, timeoutMs = SECOND_OPINION_TIMEOUT_MS): Promise<boolean | null> {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<null>((resolve) => {
      timer = setTimeout(() => {
        controller.abort();
        resolve(null);
      }, timeoutMs);
    });
    const { system, content } = buildSecondOpinion(input);
    const ask = async (): Promise<boolean | null> => {
      const reply = await this.askSmall(system, content, 10, settings, { signal: controller.signal, maxRetries: 0 });
      const word = /^\W*(yes|no)\b/i.exec(reply ?? "")?.[1].toLowerCase();
      return word ? word === "yes" : null;
    };
    try {
      return await Promise.race([ask().catch(() => null), timeout]);
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Translate one transcript line (#20, ADR 0015). Leaves a running answer
   * alone. Empty when there is nothing to show: the line is in the target
   * language already, or the reply was refused or cut off.
   */
  async translate(line: TranslateInput, settings: Settings, signal: AbortSignal): Promise<string> {
    const { system, content } = buildTranslation(line, settings.translateTo);
    // A line is at most a few hundred characters; twice that in tokens is plenty.
    const maxTokens = 200 + line.text.length * 2;
    try {
      const reply = await this.askSmall(system, content, maxTokens, settings, { signal, maxRetries: 1, timeout: TRANSLATE_TIMEOUT_MS });
      return readTranslation(reply ?? "", line.text);
    } catch (err) {
      throw new AssistantError(describeError(err));
    }
  }

  /** One or two sentences about a term the user picked (#21). */
  async explain(input: TermInput, settings: Settings): Promise<string> {
    const { system, content } = buildExplanation(input, settings.answerLanguage);
    let text: string | null;
    try {
      text = await this.askSmall(system, content, 400, settings, { maxRetries: 1, timeout: EXPLAIN_TIMEOUT_MS });
    } catch (err) {
      throw new AssistantError(describeError(err));
    }
    if (!text?.trim()) throw new AssistantError("這次沒有得到解釋，請再試一次。");
    return text.trim();
  }

  /** One short request to the small model, beside any running answer. `null` = refused or cut off. */
  private async askSmall(
    system: string,
    content: string,
    maxTokens: number,
    settings: Settings,
    options: { signal?: AbortSignal; maxRetries: number; timeout?: number },
  ): Promise<string | null> {
    const client = await this.getClient();
    const message = await client.messages.create(
      {
        model: SMALL_MODEL,
        max_tokens: maxTokens,
        thinking: { type: "disabled" },
        output_config: { effort: "low" },
        system,
        messages: [{ role: "user", content }],
      },
      { ...options, ...workspaceOptions(settings) },
    );
    this.lastContact = this.now();
    this.usage.add(SMALL_MODEL, message.model, message.usage, true);
    if (message.stop_reason === "refusal" || message.stop_reason === "max_tokens") return null;
    return message.content.map((b) => (b.type === "text" ? b.text : "")).join("");
  }

  /**
   * Check the key (and workspace) without spending tokens: look up the
   * selected model. Resolves with the model's display name. `keyOverride`
   * tests a key typed in settings before it is saved.
   */
  async testKey(settings: Settings, keyOverride?: string): Promise<string> {
    try {
      const client = keyOverride ? this.newClient(keyOverride) : await this.getClient();
      const info = await client.models.retrieve(settings.llmModel, null, workspaceOptions(settings));
      return info.display_name;
    } catch (err) {
      throw new AssistantError(describeError(err));
    }
  }

  /**
   * Ask Claude. Resolves with the final text, or `null` if this answer was
   * cancelled (by `abort()` or by a newer `ask()`).
   */
  async ask(turn: TurnInput, settings: Settings, sink: AnswerSink): Promise<AnswerResult | null> {
    const rules = { lengthRule: lengthRule(settings, turn.mode), bilingualRule: bilingualRule(settings, turn.mode) };
    const messages = () => this.conversation({ ...turn, ...rules });
    const sent = await this.send(buildSystemPrompt(settings), messages, settings, effortFor(settings, turn.mode), sink);
    if (!sent) return null;
    // The sources line is not part of the answer, nor of the memory.
    const { text, ids: sources } = turn.citeSources ? splitSources(sent.text) : { text: sent.text, ids: undefined };
    if (!sent.refused && text && turn.rewrite) {
      // A rewrite replaces the answer it rewrote, so memory keeps one
      // version per question and never lists the rewrite instruction.
      const target = turn.rewrite.answer;
      for (let i = this.history.length - 1; i >= 0; i--) {
        if (target.startsWith(this.history[i].answer)) {
          this.history[i] = { ...this.history[i], answer: text };
          break;
        }
      }
    } else if (!sent.refused && text && !turn.standalone) {
      this.history.push({ user: historyText(turn), answer: text, ...(turn.mode === "report" && { report: true as const }) });
      if (this.history.length > MAX_MEMORY_TURNS) this.history = this.history.slice(-MAX_MEMORY_TURNS);
    }
    return { text, notice: sent.notice, sources };
  }

  /**
   * One request outside the meeting's conversation (mock interview, #19): own
   * system prompt, no memory in or out. `null` when cancelled, like `ask`.
   */
  async askOnce(system: string, content: string, settings: Settings, sink: AnswerSink): Promise<AnswerResult | null> {
    const sent = await this.send(system, () => [{ role: "user", content }], settings, settings.llmEffort, sink);
    return sent && { text: sent.text, notice: sent.notice };
  }

  /** Stream one request; a newer one (or `abort`) cancels it. */
  private async send(
    system: string,
    messages: () => Anthropic.Beta.BetaMessageParam[],
    settings: Settings,
    effort: Settings["llmEffort"],
    sink: AnswerSink,
  ): Promise<{ text: string; notice?: string; refused: boolean } | null> {
    this.abort();
    const controller = new AbortController();
    this.controller = controller;
    let text = "";
    let received: Anthropic.Beta.BetaMessage | null = null;
    let complete = false;
    try {
      const client = await this.getClient();
      const fallback = FALLBACK_MODELS.has(settings.llmModel);
      const stream = client.beta.messages.stream(
        {
          model: settings.llmModel,
          max_tokens: 16000,
          system: [{ type: "text", text: system, cache_control: { type: "ephemeral" } }],
          messages: messages(),
          output_config: { effort },
          ...(fallback ? { betas: [FALLBACK_BETA], fallbacks: "default" as const } : {}),
        },
        { signal: controller.signal, ...workspaceOptions(settings) },
      );
      // Kept as it arrives, so a stopped answer still counts its input tokens.
      stream.on("streamEvent", (_event, snapshot) => (received = snapshot));
      stream.on("text", (delta) => {
        if (this.controller !== controller) return;
        text += delta;
        sink.onText(delta);
      });
      const message = await stream.finalMessage();
      received = message;
      complete = true;
      if (this.controller !== controller) return null;
      const refused = message.stop_reason === "refusal";
      const notice = refused
        ? "Claude 拒絕回答這個請求。"
        : message.stop_reason === "max_tokens"
          ? "回答太長，已被截斷。"
          : undefined;
      return { text, notice, refused };
    } catch (err) {
      if (controller.signal.aborted || err instanceof Anthropic.APIUserAbortError) return null;
      throw new AssistantError(describeError(err));
    } finally {
      this.lastContact = this.now();
      const last = received as Anthropic.Beta.BetaMessage | null; // assigned in a callback
      if (last) this.usage.add(settings.llmModel, last.model, last.usage, complete);
      if (this.controller === controller) this.controller = null;
    }
  }
}

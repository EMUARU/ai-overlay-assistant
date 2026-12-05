import type { TranscriptPayload } from "./types";

const ZH_QUESTION =
  /(什麼|甚麼|什么|怎麼|怎么|怎樣|怎样|為什麼|为什么|為何|如何|哪|多少|幾|几|是否|能不能|可不可以|可以.{0,6}嗎|會不會|会不会|有沒有|有没有|是不是|要不要|請問|请问|請你|请你|請說|请说|說明一下|说明一下|介紹一下|介绍一下|談談|谈谈|說說|说说|分享一下|舉個例|举个例|解釋|解释|比較一下|比较一下)/;
const SELF_ANNOUNCE = /^(那|好|嗯|所以)?[，, ]*(我|我們|我们)(先|再|來|来|就|想)?(簡單)?(介紹|介绍|說明|说明|分享|解釋|解释|講|讲|說說|说说)/;
const ZH_TAIL = /[嗎吗呢][\s，,。.]*$/;
const EN_START =
  /^(what|what's|how|why|when|where|who|whom|which|can|could|would|will|do|does|did|is|are|was|were|have|has|should|shall|may)\b/i;
const EN_PHRASE =
  /\b(tell me|walk me through|describe|explain|give me an example|talk about|share|how about|what about|thoughts on)\b/i;

/** Sentences of a stretch of speech, in order. */
export function sentences(text: string): string[] {
  return text
    .trim()
    .split(/(?<=[。！？!?；;])|(?<=\.)\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** The last sentence of a stretch of speech (a question usually ends it). */
export function lastSentence(text: string): string {
  const parts = sentences(text);
  return parts[parts.length - 1] ?? "";
}

/** Strip punctuation and spaces, lower-case: for matching short phrases. */
function bare(s: string): string {
  return s.replace(/[\s，,。.！!？?、…~～"'「」]/g, "").toLowerCase();
}

/** Back-channel noise that can follow a question without ending it ("嗯", "OK"). */
const FILLER = /^(嗯+|恩+|呃+|啊+|喔+|哦+|噢+|欸+|好+|好的|對|是|ok|okay|um+|uh+|hmm+|yeah|right|so)$/;

/**
 * Questions that do not ask the listener for an answer worth preparing:
 * greetings, audio / screen checks, readiness checks, tag questions.
 */
const SMALL_TALK: RegExp[] = [
  /^(你好|您好|大家好|哈囉|嗨)?(你|您)?(最近)?(好嗎|還好嗎|还好吗|好吗)$/,
  // Whole sentence only: "你有聽清楚我的問題嗎" is a real question.
  /^(請問|请问)?(現在|现在)?(你|您|大家)?(現在|现在)?(可以|能)?(聽|听)(得|的)?(到|見|见|清楚)(我|我的聲音|我的声音|聲音|声音)?(了)?(嗎|吗)?$/,
  // Whole sentence only: "你看到我畫面上的這段程式碼，有什麼問題" is a real question.
  /^(請問|请问)?(現在|现在)?(你|您|大家)?(現在|现在)?(可以|能)?(看|看得)(得)?(到|見|见)(我的?|我)?(分享的?)?(畫面|画面|螢幕|屏幕|分享)?(了)?(嗎|吗)?$/,
  /(有|有沒有|有没有)(聲音|声音|畫面|画面)(嗎|吗)?$/,
  /^(準備|准备)好了?(嗎|吗)$/,
  /^(可以|能)(開始|开始)了?(嗎|吗)$/,
  /^(我們|我们)?(開始|开始)(吧|囉|了)?$/,
  /^(吃飯|吃饭)了?(嗎|吗|沒|没)$/,
  /^(對吧|对吧|是吧|好嗎|好吗|對不對|对不对|可以嗎|可以吗|懂嗎|懂吗|明白嗎|明白吗|清楚嗎|清楚吗|ok嗎|ok吗)$/,
  /^(how are you|how's it going|how are you doing)(today)?$/,
  /^(can|could) you (hear|see) (me|my screen|my screen now|it)(now)?$/,
  /^(is|are) (my )?(audio|mic|microphone|screen|video) (ok|okay|working|clear)$/,
  /^are you ready$/,
  /^(right|ok|okay|you know|makes sense|does that make sense|is that clear|got it|alright)$/,
  /^(shall|should) we (start|begin|get started)$/,
  /^(什麼|什么|蛤|啥|嗯|what|sorry|pardon)$/,
];

/** Spoken at the end when more is coming: wait instead of answering. */
const CONTINUES =
  /我(再|先)?(補充|补充|說明|说明)一下[^？?]*$|(等一下|稍等|我說完|我说完|還有一點|还有一点|另外還有|另外还有)[^？?]*$|\b(let me (finish|add)|one more thing|before you answer|hold on)\b/i;

export function isSmallTalk(sentence: string): boolean {
  const b = bare(sentence);
  if (!b) return true;
  // Very short "questions" are reactions ("嗯？", "what?").
  if (b.length <= 1) return true;
  return SMALL_TALK.some((re) => re.test(b) || re.test(sentence.trim().toLowerCase().replace(/[?？.!。！]+$/, "")));
}

/** The other side is about to say more: hold off. */
export function continuesSpeaking(text: string): boolean {
  return CONTINUES.test(meaningfulSentences(text).at(-1) ?? "");
}

/** Sentences without trailing fillers ("…? 嗯。" -> "…?"). */
function meaningfulSentences(text: string): string[] {
  const parts = sentences(text);
  while (parts.length > 1 && FILLER.test(bare(parts[parts.length - 1]))) parts.pop();
  return parts;
}

/** The part after the last comma: catches tag questions ("…，對吧？", "…, right?"). */
function lastClause(s: string): string {
  const parts = s.split(/[，,、]/);
  return parts.length > 1 ? parts[parts.length - 1] : "";
}

/** Heuristic: does one sentence ask the listener something? */
function asks(s: string): boolean {
  if (/[？?]\s*$/.test(s)) return true;
  if (ZH_TAIL.test(s)) return true;
  // "我先介紹一下…" announces what the speaker will do; it asks nothing.
  if (ZH_QUESTION.test(s) && !SELF_ANNOUNCE.test(s)) return true;
  if (EN_START.test(s) || EN_PHRASE.test(s)) return true;
  return false;
}

/**
 * Does this stretch of speech end by asking the listener something worth
 * answering? Judged on the last meaningful sentence: trailing fillers are
 * skipped, small talk and tag questions do not count.
 */
export function looksLikeQuestion(text: string): boolean {
  const s = meaningfulSentences(text).at(-1) ?? "";
  if (!s || FILLER.test(bare(s))) return false;
  if (isSmallTalk(s)) return false;
  const tag = lastClause(s);
  if (tag && isSmallTalk(tag)) {
    // "…，好嗎？" / "…, OK?": judge what comes before the tag. A request or
    // question ("請你自我介紹一下，好嗎？") is answered; a statement seeking
    // agreement ("這樣比較快，對吧？") is not.
    const head = s.slice(0, s.length - tag.length).replace(/[，,、\s]+$/, "");
    return !!head && !isSmallTalk(head) && !CONTINUES.test(head) && asks(head);
  }
  if (CONTINUES.test(s)) return false;
  return asks(s);
}

/** Speech kept as context for the next question (characters). */
const MAX_PENDING = 600;

export interface AutoAnswerOptions {
  delayMs: number;
  /** Minimum time between two automatic answers. */
  cooldownMs?: number;
  onTrigger: (question: string) => void;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

/**
 * Decides *when* to answer without being asked: after the other side finishes
 * a question and pauses for `delayMs`. Speech that continues cancels the wait;
 * the user starting to answer themselves also cancels it.
 */
export class AutoAnswerer {
  enabled = true;
  private pending = "";
  private timer: unknown = null;
  private lastTrigger = -Infinity;
  private readonly now: () => number;
  private readonly setTimer: (fn: () => void, ms: number) => unknown;
  private readonly clearTimer: (h: unknown) => void;

  constructor(private opts: AutoAnswerOptions) {
    this.now = opts.now ?? (() => Date.now());
    this.setTimer = opts.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer = opts.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
  }

  setDelay(ms: number): void {
    this.opts = { ...this.opts, delayMs: ms };
  }

  cancel(): void {
    if (this.timer !== null) this.clearTimer(this.timer);
    this.timer = null;
  }

  reset(): void {
    this.cancel();
    this.pending = "";
  }

  onTranscript(p: TranscriptPayload): void {
    if (!this.enabled) return;
    const text = p.text.trim();
    if (p.speaker === "me") {
      // The user is already answering: the moment has passed.
      if (text) this.reset();
      return;
    }
    if (!p.isFinal) {
      if (text) this.cancel(); // still talking
      return;
    }
    if (!text) return;
    // Keep the whole stretch: a question often comes after its context.
    this.pending = (this.pending ? `${this.pending} ${text}` : text).slice(-MAX_PENDING);
    this.cancel();
    // "我補充一下…": more is coming, so give them longer before deciding.
    const wait = continuesSpeaking(this.pending) ? this.opts.delayMs * 3 : this.opts.delayMs;
    this.timer = this.setTimer(() => this.fire(), wait);
  }

  private fire(): void {
    this.timer = null;
    let question = this.pending;
    // They said more was coming ("我補充一下") but stayed quiet for three
    // pauses: answer what they asked before that.
    if (continuesSpeaking(question)) question = meaningfulSentences(question).slice(0, -1).join(" ");
    if (!looksLikeQuestion(question)) return;
    if (this.now() - this.lastTrigger < (this.opts.cooldownMs ?? 5000)) return;
    this.lastTrigger = this.now();
    this.pending = "";
    this.opts.onTrigger(question);
  }
}

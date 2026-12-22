import { addressee } from "./addressee";
import type { TranscriptPayload } from "./types";

/** 幾 after a number is "a few", not "how many": 三十幾個服務. */
const ZH_QUESTION =
  /(什麼|甚麼|什么|怎麼|怎么|怎樣|怎样|為什麼|为什么|為何|如何|哪|多少|多(?:久|大|長|快|高|常|遠)|(?<![一二三四五六七八九十百兩\d])[幾几]|是否|能不能|可不可以|可以.{0,6}嗎|會不會|会不会|有沒有|有没有|是不是|要不要|請問|请问|請你|请你|請說|请说|說明一下|说明一下|介紹一下|介绍一下|談談|谈谈|說說|说说|分享一下|講一下|說一下|说一下|聊一下|聊聊|講講|舉個例|举个例|解釋|解释|比較一下|比较一下)/;
const SELF_ANNOUNCE = /^(那|好|嗯|所以)?[，, ]*(我|我們|我们)(先|再|來|来|就|想)?(簡單)?(介紹|介绍|說明|说明|分享|解釋|解释|講|讲|說說|说说|說一下|说一下)/;
const ZH_TAIL = /[嗎吗呢][\s，,。.]*$/;
const EN_START =
  /^(what|what's|how|why|when|where|who|whom|which|can|could|would|will|do|does|did|is|are|was|were|have|has|should|shall|may)\b/i;
const EN_PHRASE =
  /\b(tell me|(walk|talk) (me|us) through|(please|can you|could you) (describe|explain|share)|give me an example|how about|what about|thoughts on|i'd (like|love) to (hear|know|understand)|i'm curious|i'm interested in (how|why|what))\b|^(describe|explain|share|talk about)\b/i;
/** Asking without a question word: "我想了解你…", "想聽聽你…". */
const ZH_WANTS = /(想|比較|很|蠻|滿)(要)?(了解|知道|聽聽|聽你|請教|問|好奇)/;
/**
 * Statements that contain a question word. Checked only when the sentence has
 * no question mark or 嗎/呢 at the end.
 */
const ZH_NOT_ASKING: RegExp[] = [
  /(?<!有)沒(有)?(什麼|甚麼|多少|幾)/,
  /(不管|無論|不論|隨便|不知道|不確定|不曉得)/,
  /(有什麼|哪裡).{0,8}(隨時|都可以|再(問|跟|說|聯絡))/,
  /(多少|幾|怎麼|什麼).{0,3}都/,
  /(這|那)就?是(為什麼|為何|怎麼)/,
  /^(?!.*[你妳您]).*(有|這|那|好|前|後|過)幾(個|位|年|天|次|週|周|月|季|十|百)/,
  /(我|我們|人資|主管|同事|有人|之後|後面|等一下|待會|稍後|會後).{0,8}會.{0,12}(說明|解釋|介紹|分享|寄|講|告訴)/,
  /(其實)?不(重要|是重點)[。.]?$/,
  /^關於.*(都|有寫|會)/,
  /(問|告訴|教)(過)?(我|我們).{0,6}(怎麼|如何|為什麼|什麼|哪)/,
];
/** "What we do here is…", "When I joined, …", "The reason why…": English statements that start like questions. */
const EN_NOT_ASKING =
  /^(what|where|how|who|when|why|which) (i|we|you|they|he|she|it|matters|happens|happened)\b.*\b(is|are|was|were|matters)\b|^(when|where|while) (i|we|they|he|she)\b|^(is|was) what\b|^(what|who) matters\b/i;

/** Sentences of a stretch of speech, in order. */
export function sentences(text: string): string[] {
  return text
    .trim()
    .split(/(?<=[。！？!?；;])|(?<=\.)(?<!\b(?:dr|mr|mrs|ms|prof)\.)\s+/i)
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
  /^(你|你們|大家)?(吃飯|吃饭|吃飽|吃饱|吃過飯)了?(嗎|吗|沒|没)$/,
  /(收到|有).{0,4}(連結|链接|邀請|會議室).{0,4}(嗎|吗)$/,
  /^(?!.*(為什麼|怎麼|如何))(我|你|妳|您)(的|們的|那邊的?|這邊的?)?(網路|网络|訊號|連線|聲音|畫面).{0,6}(卡|斷|lag|不穩|雜音).{0,4}$/i,
  /^(你|你們|您)?(那邊|這邊|那裡).{0,6}(吵|冷|熱|下雨).{0,2}$/,
  /^(你|你們|大家)?(還|都)?在(線上|嗎|吗)(嗎|吗)?$/,
  /^(對吧|对吧|是吧|好嗎|好吗|對不對|对不对|可以嗎|可以吗|懂嗎|懂吗|明白嗎|明白吗|清楚嗎|清楚吗|ok嗎|ok吗)$/,
  /^(how are you|how's it going|how are you doing)(today)?$/,
  /^(can|could) you (hear|see) (me|my screen|my screen now|it)(now)?$/,
  /^(is|are) (my )?(audio|mic|microphone|screen|video) (ok|okay|working|clear)$/,
  /^are you (ready|still there|there)$/,
  /^(did you have|how was) (a )?(good|nice|great|your)? ?(weekend|day|holiday|trip|lunch)$/,
  /^(right|ok|okay|you know|makes sense|does that make sense|is that clear|got it|alright)$/,
  /^(shall|should) we (start|begin|get started)$/,
  /^(什麼|什么|蛤|啥|嗯|what|sorry|pardon)$/,
  /^(剛剛斷線了)?(大家|各位|人)都?(到|進來|上線)(齊|了)?(嗎|吗)$/,
  /(天氣|天气).{0,6}(好|冷|熱|不錯|怎麼樣|對不對|吧|嗎)+$/,
  /^(你|你們|您)(那邊|那裡|那里)?(現在)?(幾點|几点)(了)?$/,
  /^(今天|最近|週末|周末)?過得?(好嗎|怎麼樣|怎样|如何|還好嗎)$/,
  /^(今天|最近|週末|周末)(好嗎|怎麼樣|還好嗎)$/,
  /(幫我|幫忙|先|請|可以|能)你?(靜音|開麥|關麥|開鏡頭|關鏡頭|開麥克風|關麥克風).{0,4}$/,
  /^(你|妳|您)的?(麥克風|鏡頭)(好像|是不是|有)?(有|沒)?(開|關|打開|聲音)(了|著)?(嗎|吗)?$/,
  /(再|重複|重复)(說|讲|講|試|试)?(一次|一遍)(嗎|吗)?$/,
  /^(聲音|声音|畫面|画面)(有)?(出來|清楚|正常|還好)(了)?(嗎|吗)$/,
  /^那?(我們|我们)?(可以|能|要)?(開始|开始)了?(嗎|吗)$/,
  /^(how's|how is|how was) (everyone|everybody|your (day|week|weekend|morning)|it)( doing| going)?( today| so far)?$/,
  /^(is|are) (everyone|everybody|we all) (here|in|on|ready)$/,
  /^(can|could) (you|everyone|everybody|you guys|you all) (hear|see) (me|us|my screen|the (slides?|screen)|it)( now| okay| ok| clearly)?$/,
  /^(sorry )?(can|could) you (repeat|say) (that|it|the question)( again)?$/,
  /^(can|could) you (speak up|talk louder|mute|unmute)\b.*$/,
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

type Asks = "yes" | "weak" | "no";

/** Openers that hide the question word: "And why…", "So what…", "Okay, …". */
const EN_LEAD = /^((and|so|but|okay|ok|well|alright|now|then|great|right|yeah)[\s,]+)+/i;

/** Heuristic: does one sentence ask the listener something? "weak": only a word hints at it. */
function asks(sentence: string): Asks {
  const s = sentence.replace(EN_LEAD, "");
  if (/[？?]\s*$/.test(s)) return "yes";
  // "我先介紹一下…" announces what the speaker will do; it asks nothing.
  if (SELF_ANNOUNCE.test(s)) return "no";
  if (ZH_TAIL.test(s)) return "yes";
  // "如果你不知道答案，你會怎麼辦": what comes before the comma is only context.
  const last = lastClause(s);
  const own = /[你妳您]/.test(last) && ZH_QUESTION.test(last) ? last : s;
  if (ZH_NOT_ASKING.some((re) => re.test(own))) return "no";
  // "How do you …" asks; "How we work is …" does not.
  if (EN_PHRASE.test(s)) return "yes";
  if (EN_START.test(s)) {
    // "When I say scale, what do you think of" still asks after the comma.
    const asked = EN_START.test(last.trim()) && !EN_NOT_ASKING.test(last.trim());
    return EN_NOT_ASKING.test(s) && !asked ? "no" : "yes";
  }
  if (ZH_WANTS.test(s)) return "yes";
  // An invitation to answer: "沒有標準答案，你就照你的想法說".
  if (/[你妳您]就.{0,8}(說|講|回答)(就好|就可以)?[。.！!]?$/.test(s)) return "yes";
  // A choice put to the listener: "你偏好 A 還是 B".
  if (/^.{0,6}[你妳您].*還是/.test(s)) return "yes";
  if (ZH_QUESTION.test(s)) return /[你妳您]|請/.test(s) ? "yes" : "weak";
  return "no";
}

export interface JudgeOptions {
  /** What others call the user; a question to someone else is skipped. */
  names?: readonly string[];
  /**
   * One interviewer, one candidate: with no names set, a name is most likely
   * the user's own, so nothing is skipped because of it.
   */
  oneOnOne?: boolean;
}

export interface Judgement {
  answer: boolean;
  /** The rules could be wrong here: a small model may be asked (#69). */
  unsure: boolean;
  /** The question names someone else. */
  toOther: boolean;
}

/** Does one sentence ask for an answer, whoever it is addressed to? */
function sentenceAsks(s: string): Asks {
  if (!s || FILLER.test(bare(s)) || isSmallTalk(s)) return "no";
  // Small talk said to a crowd or after an opener: "哈囉，聽得見嗎？".
  const opened = s.replace(/^((?:大家|各位|你|您)?(?:早安|午安|晚安|早|好)|哈囉|嗨|那|不好意思|剛剛.{1,6}了|hi|hello|hey|sorry)[\s，,]+/i, "");
  if (opened !== s && isSmallTalk(opened)) return "no";
  const tag = lastClause(s);
  if (tag && isSmallTalk(tag)) {
    // "…，好嗎？" / "…, OK?": judge what comes before the tag. A request or
    // question ("請你自我介紹一下，好嗎？") is answered; a statement seeking
    // agreement ("這樣比較快，對吧？") is not.
    const head = s.slice(0, s.length - tag.length).replace(/[，,、\s]+$/, "");
    return !head || isSmallTalk(head) || CONTINUES.test(head) ? "no" : asks(head);
  }
  return CONTINUES.test(s) ? "no" : asks(s);
}

/**
 * Does this stretch of speech end by asking the user something worth
 * answering? Judged on the last meaningful sentence: trailing fillers are
 * skipped, small talk, tag questions and questions that name someone else do
 * not count.
 */
export function judge(text: string, opts: JudgeOptions = {}): Judgement {
  const parts = meaningfulSentences(text);
  const last = parts.at(-1) ?? "";
  const names = opts.names ?? [];
  const who = addressee(last, names);
  const strength = sentenceAsks(last);
  const skip = (unsure = false, toOther = false): Judgement => ({ answer: false, unsure, toOther });
  if (who === "other") {
    if (!opts.oneOnOne || names.length) return skip(false, true);
    return { answer: strength !== "no", unsure: strength !== "no", toOther: false };
  }
  if (strength === "no") return skip();
  // "Michael，進度如何？什麼時候會好？": the second question is still Michael's,
  // unless the user is named or the speaker turned to "那你…".
  const before = parts.at(-2) ?? "";
  if (who === "none" && names.length + Number(!opts.oneOnOne) > 0 && !/^那?[，,\s]*[你妳您]/.test(last)) {
    if (addressee(before, names) === "other" && sentenceAsks(before) !== "no") return skip(true, true);
  }
  return { answer: true, unsure: strength === "weak" || who === "maybe", toOther: false };
}

export function looksLikeQuestion(text: string, opts: JudgeOptions = {}): boolean {
  return judge(text, opts).answer;
}

/** Speech kept as context for the next question (characters). */
const MAX_PENDING = 600;

export interface AutoAnswerOptions {
  delayMs: number;
  /** A question this soon after the last automatic answer joins it (#66). */
  cooldownMs?: number;
  /** `merged`: `question` holds the earlier question too, for one answer to both. */
  onTrigger: (question: string, merged: boolean) => void;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

/**
 * Asked when the rules are unsure: should `question` be answered? `null` = no
 * usable reply (timeout, offline, …), so the rules decide (#69).
 */
export type SecondOpinion = (question: string) => Promise<boolean | null>;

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
  /** What the last automatic answer was about; empty once the user spoke. */
  private lastQuestion = "";
  private judgeOpts: JudgeOptions = {};
  private secondOpinion: SecondOpinion | null = null;
  /** Changes whenever the moment passes, so a late second opinion is ignored. */
  private moment = 0;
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

  setJudging(opts: JudgeOptions): void {
    this.judgeOpts = opts;
  }

  /** `null`: the rules decide alone. */
  setSecondOpinion(ask: SecondOpinion | null): void {
    this.secondOpinion = ask;
  }

  cancel(): void {
    this.moment++;
    if (this.timer !== null) this.clearTimer(this.timer);
    this.timer = null;
  }

  /** The user asked for an answer: it wins over a pending one, and the next question does not join the one before it. */
  manual(): void {
    this.cancel();
    this.lastQuestion = "";
  }

  reset(): void {
    this.cancel();
    this.pending = "";
    this.lastQuestion = "";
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
    const j = judge(question, this.judgeOpts);
    // Counted from the end of the pause, not from when the second opinion arrives.
    const merged = !!this.lastQuestion && this.now() - this.lastTrigger < (this.opts.cooldownMs ?? 5000);
    if (!j.unsure || !this.secondOpinion) {
      this.settle(question, j.answer, j.toOther, merged);
      return;
    }
    const moment = this.moment;
    void this.secondOpinion(question)
      .catch(() => null)
      .then((opinion) => {
        // They went on talking, the user spoke, or auto answer was turned off.
        if (moment !== this.moment || !this.enabled) return;
        this.settle(question, opinion ?? j.answer, j.toOther, merged);
      });
  }

  private settle(question: string, answer: boolean, toOther: boolean, merged: boolean): void {
    if (!answer) {
      // Someone else's question is no context for the next one either.
      if (toOther) this.pending = "";
      return;
    }
    if (merged) question = `${this.lastQuestion} ${question}`.slice(-MAX_PENDING);
    this.lastTrigger = this.now();
    this.lastQuestion = question;
    this.pending = "";
    this.opts.onTrigger(question, merged);
  }
}

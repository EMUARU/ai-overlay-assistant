// The user's own answers (#114, SPEC F7.1c): the list in Settings, and the
// answers of a report that can be kept. Stored and searched in overlay-core
// answer_bank.rs.

import type { Backend } from "./api";
import { OWN_WORDS, PRACTISE } from "./report";
import type { OwnAnswer } from "./types";

export interface QuestionAndAnswer {
  question: string;
  /** "" = the report has nothing to keep for this question. */
  answer: string;
  /** Why it should be practised again (#79); "" = it went well enough. */
  weak: string;
}

const plain = (s: string) => s.replace(/\*\*|`/g, "").trim();

const NUMBERED = /^\d+\s*[.、．]\s*/;
const point = (label: string) => new RegExp(`^[-*]\\s+\\*\\*${label}\\s*[：:]?\\s*\\*\\*\\s*[：:]?\\s*(.*)$`);
const OWN_LINE = point(OWN_WORDS);
const WEAK_LINE = point(PRACTISE);

/** Every numbered question of a report with what the user said, in order; none in any other answer. */
export function reportAnswers(markdown: string): QuestionAndAnswer[] {
  if (!/^# 會後報告/m.test(markdown)) return [];
  const out: QuestionAndAnswer[] = [];
  let inQuestion = false;
  let reading = false;
  for (const line of markdown.split("\n")) {
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      reading = false;
      inQuestion = heading[1] === "###" && NUMBERED.test(heading[2]);
      if (inQuestion) out.push({ question: plain(heading[2].replace(NUMBERED, "")), answer: "", weak: "" });
      continue;
    }
    if (!inQuestion) continue;
    const own = OWN_LINE.exec(line);
    if (own) {
      out[out.length - 1].answer = plain(own[1]);
      reading = true;
    } else if (/^[-*]\s/.test(line)) {
      reading = false;
      const weak = WEAK_LINE.exec(line);
      if (weak) out[out.length - 1].weak = plain(weak[1]);
    }
    // The model may break the line although it was asked not to.
    else if (reading && line.trim()) out[out.length - 1].answer = `${out[out.length - 1].answer}\n${plain(line)}`.trim();
  }
  return out;
}

/** Saves an answer and says what happened, for the button that was pressed. */
export type SaveAnswer = (question: string, answer: string) => Promise<{ ok: boolean; text: string }>;

export const SAVE_LABEL = "存入答案庫";

/** A 存入答案庫 button under each question of a rendered report that has an answer. */
export class ReportButtons {
  /** The report is rendered again when the user browses: remember what was kept. */
  private readonly kept = new Map<string, string>();

  constructor(private readonly save: SaveAnswer) {}

  attach(box: HTMLElement, markdown: string): void {
    const answers = reportAnswers(markdown);
    const headings = [...box.querySelectorAll("h3")].filter((h) => NUMBERED.test(h.textContent ?? ""));
    if (headings.length !== answers.length) return; // never the answer of another question
    headings.forEach((h, i) => {
      const { question, answer } = answers[i];
      if (!answer) return;
      const key = `${question}\n${answer}`;
      const button = box.ownerDocument.createElement("button");
      button.type = "button";
      button.className = "small bank-save";
      button.textContent = this.kept.get(key) ?? SAVE_LABEL;
      button.disabled = this.kept.has(key);
      button.addEventListener("click", async () => {
        button.disabled = true;
        const { ok, text } = await this.save(question, answer);
        if (ok) this.kept.set(key, text);
        button.textContent = ok ? text : SAVE_LABEL;
        button.disabled = ok;
      });
      // After the points of this question.
      let last: Element = h;
      while (last.nextElementSibling && !/^H[1-6]$/.test(last.nextElementSibling.tagName)) last = last.nextElementSibling;
      last.after(button);
    });
  }
}

const EMPTY = "還沒有答案。可以自己寫，或從會後報告、模擬面試存入；只存在這台電腦。";

export class AnswerBankPanel {
  private answers: OwnAnswer[] = [];
  /** Id of the answer in the editor; null = a new one. */
  private edited: string | null = null;
  private busy = false;

  constructor(
    private readonly doc: Document,
    private readonly backend: Pick<Backend, "answersList" | "answersSave" | "answersRemove">,
  ) {}

  private el<T extends HTMLElement>(sel: string): T {
    return this.doc.querySelector<T>(sel)!;
  }

  private get question(): HTMLInputElement {
    return this.el<HTMLInputElement>("#bank-question");
  }

  private get answer(): HTMLTextAreaElement {
    return this.el<HTMLTextAreaElement>("#bank-answer");
  }

  bind(): void {
    this.el("#bank-add").addEventListener("click", () => this.edit(null));
    this.el("#bank-cancel").addEventListener("click", () => this.closeEditor());
    this.el("#bank-save").addEventListener("click", () => void this.save());
    this.question.addEventListener("keydown", (e) => {
      if (e.key !== "Enter" || e.isComposing) return;
      e.preventDefault(); // would save the whole settings form
      this.answer.focus();
    });
  }

  async refresh(): Promise<void> {
    try {
      this.answers = await this.backend.answersList();
    } catch (e) {
      this.answers = [];
      this.say(message(e), true);
    }
    this.render();
  }

  private edit(a: OwnAnswer | null): void {
    this.edited = a?.id ?? null;
    this.question.value = a?.question ?? "";
    this.answer.value = a?.answer ?? "";
    this.say("");
    this.el("#bank-editor").hidden = false;
    this.question.focus();
  }

  private closeEditor(): void {
    this.el("#bank-editor").hidden = true;
    this.edited = null;
  }

  private async save(): Promise<void> {
    await this.change(async () => {
      const { replaced } = await this.backend.answersSave(this.edited, this.question.value, this.answer.value);
      this.closeEditor();
      return replaced ? "已存入，取代了同一題原本的答案" : "已存入";
    });
  }

  private async remove(a: OwnAnswer): Promise<void> {
    await this.change(async () => {
      await this.backend.answersRemove(a.id);
      if (this.edited === a.id) this.closeEditor();
      return `已移除「${a.question}」`;
    });
  }

  private async change(work: () => Promise<string>): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      const done = await work();
      await this.refresh();
      this.say(done);
    } catch (e) {
      this.say(message(e), true); // what was typed stays in the editor
    } finally {
      this.busy = false;
    }
  }

  private say(text: string, error = false): void {
    const status = this.el("#bank-status");
    status.textContent = text;
    status.classList.toggle("error", error);
    status.classList.toggle("muted", !error);
  }

  private render(): void {
    const list = this.el("#bank-list");
    if (!this.answers.length) {
      const li = this.doc.createElement("li");
      li.className = "muted";
      li.textContent = EMPTY;
      list.replaceChildren(li);
      return;
    }
    list.replaceChildren(
      ...this.answers.map((a) => {
        const li = this.doc.createElement("li");
        const name = this.doc.createElement("span");
        name.className = "kb-name";
        name.textContent = a.question;
        name.title = a.answer;
        const button = (text: string, run: () => void) => {
          const b = this.doc.createElement("button");
          b.type = "button";
          b.className = "small";
          b.textContent = text;
          b.setAttribute("aria-label", `${text} ${a.question}`);
          b.addEventListener("click", run);
          return b;
        };
        li.append(name, button("修改", () => this.edit(a)), button("移除", () => void this.remove(a)));
        return li;
      }),
    );
  }
}

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

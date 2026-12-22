// Rules of the auto answer that must hold for any input (#38).
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { AutoAnswerer, looksLikeQuestion } from "../src/autoAnswer";
import { CATEGORY_LABEL, type Category, FRESH, LISTENER_NAMES, MORE, TUNE } from "./data/autoAnswerCases";

const SENTENCES = (Object.keys(CATEGORY_LABEL) as Category[]).flatMap((k) => [TUNE, MORE, FRESH].flatMap((set) => set[k].map(([text]) => text)));
const sentence = fc.constantFrom(...SENTENCES);
const blank = fc.array(fc.constantFrom(" ", "\n", "\t", "　"), { maxLength: 4 }).map((c) => c.join(""));
const filler = fc.array(fc.constantFrom("嗯。", "嗯嗯。", "好。", "OK. ", "對。", "啊。", "Yeah. "), { maxLength: 3 }).map((f) => f.join(""));

describe("looksLikeQuestion", () => {
  const opts = { names: LISTENER_NAMES };

  it("blanks around the text and fillers after it change nothing", async () => {
    await fc.assert(
      fc.property(blank, sentence, blank, filler, (a, text, b, tail) => {
        const ended = /[。.？?！!]$/.test(text) ? text : `${text}。`;
        expect(looksLikeQuestion(a + text + b, opts)).toBe(looksLikeQuestion(text, opts));
        expect(looksLikeQuestion(`${ended} ${tail}`, opts)).toBe(looksLikeQuestion(ended, opts));
      }),
      { numRuns: 2000 },
    );
  });

  it("any text gets an answer, quickly", async () => {
    await fc.assert(
      fc.property(fc.string({ unit: "grapheme", maxLength: 600 }), sentence, fc.nat(20), (noise, text, n) => {
        const start = performance.now();
        looksLikeQuestion(noise + text.repeat(n), opts);
        expect(performance.now() - start).toBeLessThan(1000); // no runaway regular expression
      }),
      { numRuns: 500 },
    );
  });
});

const squeeze = (s: string): string => s.replace(/\s/g, "");

describe("AutoAnswerer", () => {
  const DELAY = 1200;
  const COOLDOWN = 5000;
  type Event = { kind: "them" | "me" | "interim"; text: string } | { kind: "manual" } | { kind: "wait"; ms: number };
  const event: fc.Arbitrary<Event> = fc.oneof(
    { weight: 4, arbitrary: sentence.map((text): Event => ({ kind: "them", text })) },
    { weight: 1, arbitrary: sentence.map((text): Event => ({ kind: "me", text })) },
    { weight: 1, arbitrary: sentence.map((text): Event => ({ kind: "interim", text })) },
    { weight: 1, arbitrary: fc.constant<Event>({ kind: "manual" }) },
    { weight: 5, arbitrary: fc.integer({ min: 1, max: 7000 }).map((ms): Event => ({ kind: "wait", ms })) },
  );

  /** Something said, then a pause long enough to decide: random waits alone seldom reach the cooldown. */
  const turn = fc.tuple(sentence, fc.integer({ min: DELAY, max: 4 * DELAY })).chain(([text, ms]) =>
    // Now and then something happens before the pause.
    fc.option(event, { freq: 3 }).map((before): Event[] => [{ kind: "them", text }, ...(before ? [before] : []), { kind: "wait", ms }]),
  );
  const talk = fc.array(fc.oneof({ weight: 2, arbitrary: turn }, { weight: 1, arbitrary: event.map((e) => [e]) }), { maxLength: 20 }).map((t) => t.flat());

  it("answers only after a pause, never what was asked before the user spoke, and joins close questions", async () => {
    let answers = 0;
    let joined = 0;
    await fc.assert(
      fc.property(talk, (events) => {
        let now = 0;
        let timers: { at: number; fn: () => void }[] = [];
        /** What the other side finished saying since the user last spoke or got an answer. */
        let since: string[] = [];
        /** When the other side last said anything; null while they are mid-sentence or nothing is new. */
        let quietFrom = null as number | null;
        let last = null as { at: number; open: boolean; question: string } | null;
        const auto = new AutoAnswerer({
          delayMs: DELAY,
          cooldownMs: COOLDOWN,
          now: () => now,
          setTimer: (fn, ms) => {
            const t = { at: now + ms, fn };
            timers.push(t);
            return t;
          },
          clearTimer: (h) => (timers = timers.filter((t) => t !== h)),
          onTrigger: (question, merged) => {
            answers++;
            joined += Number(merged);
            expect(quietFrom, "no trigger while they talk or after the user spoke").not.toBeNull();
            expect(now - quietFrom!).toBeGreaterThanOrEqual(DELAY);
            // All of it was said after the user last spoke, and none of it was answered before.
            const own = merged && question.length < 600 ? question.slice(last!.question.length + 1) : question;
            if (merged && question.length < 600) expect(question.startsWith(last!.question)).toBe(true);
            if (question.length < 600) expect(squeeze(since.join(""))).toContain(squeeze(own)); // longer ones are cut
            // Within the cooldown it joins the last answer, unless the user took over in between.
            expect(merged).toBe(!!last?.open && now - last.at < COOLDOWN);
            last = { at: now, open: true, question };
            quietFrom = null;
            since = [];
          },
        });
        auto.setJudging({ names: LISTENER_NAMES });
        for (const e of events) {
          if (e.kind === "wait") {
            const end = now + e.ms;
            for (;;) {
              const due = timers.filter((t) => t.at <= end).sort((a, b) => a.at - b.at)[0];
              if (!due) break;
              timers = timers.filter((t) => t !== due);
              now = due.at;
              due.fn();
            }
            now = end;
          } else if (e.kind === "manual") {
            auto.manual();
            quietFrom = null;
            if (last) last.open = false;
          } else {
            const speaker = e.kind === "me" ? "me" : "them";
            auto.onTranscript({ speaker, text: e.text, isFinal: e.kind !== "interim", start: 0, duration: 0 });
            if (e.kind === "them") {
              since.push(e.text);
              quietFrom = now;
            } else {
              quietFrom = null;
              if (e.kind === "me") {
                since = [];
                if (last) last.open = false;
              }
            }
          }
        }
      }),
      { numRuns: 1000 },
    );
    // The random conversations do reach the interesting cases.
    expect(answers).toBeGreaterThan(100);
    expect(joined).toBeGreaterThan(100);
  });
});

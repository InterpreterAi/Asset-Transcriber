import { describe, expect, it } from "vitest";
import type { Token } from "@soniox/speech-to-text-web";
import { LiveTranscript } from "./live-transcript";
import { CLOSE_BUBBLE_AFTER_MS, glossaryForPolishLine, shouldCloseBubble, sonioxXPolishKey, withPolish } from "./polish-bubble";
import { attachNonFinalRows, joinContinuedRows } from "./rows-from-tokens";

const END = { text: "<end>", is_final: true, confidence: 1 } as Token;
function said(text: string, ms: number, opts: { final?: boolean; lang?: string } = {}): Token {
  return { text, is_final: opts.final ?? true, confidence: 1, speaker: "1", language: opts.lang ?? "en", start_ms: ms - 200, end_ms: ms, translation_status: "original" } as Token;
}
function translated(text: string): Token {
  return { text, is_final: true, confidence: 1, language: "ar", source_language: "en", translation_status: "translation" } as unknown as Token;
}
const first = [said(" I have pain in my chest.", 2000), translated(" لدي ألم في صدري."), END];
const more = [said(" It started two days ago.", 5000), translated(" بدأ قبل يومين."), END];

describe("closing a bubble", () => {
  it("waits for the silence, and only closes a bubble that gets the better translation", () => {
    const row = (tokens: Token[]) => {
      const t = new LiveTranscript();
      t.push(tokens);
      return t.rows().at(-1);
    };
    expect(shouldCloseBubble(row(first), CLOSE_BUBBLE_AFTER_MS - 1, "en", "ar")).toBe(false);
    expect(shouldCloseBubble(row(first), CLOSE_BUBBLE_AFTER_MS, "en", "ar")).toBe(true);
    expect(shouldCloseBubble(row(first.slice(0, 2)), 9000, "en", "ar")).toBe(false);
    expect(shouldCloseBubble(row([said(" Okay.", 500), END]), 9000, "en", "ar")).toBe(false);
    expect(shouldCloseBubble(undefined, 9000, "en", "ar")).toBe(false);
  });

  it("keeps the better translation when the same person goes on after closing", () => {
    const t = new LiveTranscript();
    t.push(first);
    t.closeLastRow();
    const polished = { [sonioxXPolishKey(t.rows()[0]!, 0)]: "أشعر بألم في صدري." };
    const show = (live: Token[]) =>
      withPolish(attachNonFinalRows(t.rows(), live), t.rows().length, polished).map((r) => [
        `${r.origFinal}${r.origPartial}`.trim(),
        `${r.transFinal}${r.transPartial}`.trim(),
      ]);
    const done = ["I have pain in my chest.", "أشعر بألم في صدري."];
    expect(show([])).toEqual([done]);
    expect(show([said(" It", 4000, { final: false })])).toEqual([done, ["It", ""]]);
    t.push(more);
    expect(show([])).toEqual([done, ["It started two days ago.", "بدأ قبل يومين."]]);
  });

  it("continues the same bubble before closing, and never shows the better text on it", () => {
    const t = new LiveTranscript();
    t.push(first);
    const polished = { [sonioxXPolishKey(t.rows()[0]!, 0)]: "أشعر بألم في صدري." };
    expect(withPolish(t.rows(), 1, polished)[0]!.transFinal.trim()).toBe("لدي ألم في صدري.");
    t.push(more);
    expect(t.rows().map((r) => r.origFinal.trim())).toEqual(["I have pain in my chest. It started two days ago."]);
  });

  it("shows one bubble for the same person, and a new one for someone else", () => {
    const t = new LiveTranscript();
    t.push(first);
    t.closeLastRow();
    const polished = { [sonioxXPolishKey(t.rows()[0]!, 0)]: "أشعر بألم في صدري." };
    const page = (live: Token[]) => joinContinuedRows(withPolish(attachNonFinalRows(t.rows(), live), t.rows().length, polished));
    const text = (live: Token[]) => page(live).map((r) => `${r.origFinal}${r.origPartial}`.trim());
    const id = page([])[0]!.id;
    expect(text([said(" It", 4000, { final: false })])).toEqual(["I have pain in my chest. It"]);
    t.push(more);
    expect(text([])).toEqual(["I have pain in my chest. It started two days ago."]);
    expect(page([])[0]!.transFinal.trim()).toBe("أشعر بألم في صدري. بدأ قبل يومين.");
    expect(page([])[0]!.id).toBe(id);
    t.closeLastRow();
    t.push([{ ...said(" Which side does it hurt?", 8000), speaker: "2" } as Token, END]);
    expect(text([])).toHaveLength(2);
    t.closeLastRow();
    t.push([{ ...said(" Please show me where.", 20_000), speaker: "2" } as Token, END]);
    expect(text([])).toHaveLength(3);
    expect(text([said(" هنا في", 22_500, { final: false, lang: "ar" })])).toHaveLength(4);
  });

  it.each([" Okay.", " Mm-hmm.", " Yes."])("keeps a short%s after the phrase in the same person's bubble", (word) => {
    const page = (speaker: string, live: boolean) => {
      const t = new LiveTranscript();
      t.push(first);
      t.closeLastRow();
      const token = { ...said(word, 5000, { final: !live }), speaker } as Token;
      if (!live) t.push([token, END]);
      return joinContinuedRows(attachNonFinalRows(t.rows(), live ? [token] : [])).map((r) => `${r.origFinal}${r.origPartial}`.trim());
    };
    expect(page("1", true)).toEqual([`I have pain in my chest.${word}`]);
    expect(page("1", false)).toEqual([`I have pain in my chest.${word}`]);
    // Someone else nodding along does not cut the story. Answers to a question are tested below.
    expect(page("2", false)).toEqual([`I have pain in my chest.${word}`]);
  });

  describe("a short yes during someone's story", () => {
    const line = (text: string, speaker: string, ms: number, lang = "ar") => [{ ...said(text, ms, { lang }), speaker } as Token, END];
    const page = (tokens: Token[], live: Token[] = []) => {
      const t = new LiveTranscript();
      t.push(tokens);
      return joinContinuedRows(attachNonFinalRows(t.rows(), live)).map((r) => `${r.origFinal}${r.origPartial}`.trim());
    };
    const story = line(" وقال لي الدكتور ما في داعي.", "1", 3000);
    const yes = line(" نعم.", "2", 4500);
    const goesOn = line(" لأن بس ما عملت أي جهد.", "1", 7000);

    it("is never written when the story goes on", () => {
      expect(page([...story, ...yes])).toEqual(["وقال لي الدكتور ما في داعي."]);
      const live = { ...said(" لأن بس", 6000, { final: false, lang: "ar" }), speaker: "1" } as Token;
      expect(page([...story, ...yes], [live])).toEqual(["وقال لي الدكتور ما في داعي. لأن بس"]);
      expect(page([...story, ...yes, ...goesOn])).toEqual(["وقال لي الدكتور ما في داعي. لأن بس ما عملت أي جهد."]);
    });

    it("is written as a reply when anyone else speaks next", () => {
      expect(page([...story, ...yes, ...line(" Okay, let me check that.", "3", 7000, "en")])[0]).toBe("وقال لي الدكتور ما في داعي. نعم.");
    });

    it("does not flash while it is live, and a real sentence that starts with it shows", () => {
      const live = (text: string) => ({ ...said(text, 4500, { final: false, lang: "ar" }), speaker: "1" }) as Token;
      expect(page(story, [live(" نعم")])).toEqual(["وقال لي الدكتور ما في داعي."]);
      expect(page(story, [live(" نعم، عندي طبيب")])).toEqual(["وقال لي الدكتور ما في داعي. نعم، عندي طبيب"]);
    });

    it("keeps real answers in their own bubble", () => {
      expect(page([...line(" هل عندك ألم في الصدر؟", "1", 3000), ...yes])).toHaveLength(2);
      expect(page([...line(" You still take the medicine.", "1", 3000, "en"), ...yes])).toHaveLength(2);
      expect(page([...story, ...line(" لا.", "2", 4500)])).toHaveLength(2);
      expect(page([...story, ...line(" نعم عندي ألم شديد.", "2", 4500)])).toHaveLength(2);
      expect(page([...story, ...line(" نعم.", "2", 20_000)])).toHaveLength(2);
    });

    it("gives the next person a new bubble after the yes", () => {
      expect(page([...story, ...yes, ...line(" متى كان هذا بالضبط؟", "3", 7000)])).toHaveLength(2);
    });
  });

  it("sends only glossary terms that were really said", () => {
    const pairs = [{ source: "ER", target: "غرفة الطوارئ" }, { source: "OR", target: "غرفة العمليات" }, { source: "IUD", target: "اللولب الرحمي" }];
    expect(glossaryForPolishLine("Oh, you use it there too?", pairs)).toEqual([]);
    expect(glossaryForPolishLine("Is it scheduled for today or tomorrow?", pairs)).toEqual([]);
    expect(glossaryForPolishLine("Go to the ER to have an IUD placed.", pairs).map((p) => p.source)).toEqual(["ER", "IUD"]);
  });

  it("stays closed when repeated copies after it are dropped", () => {
    const t = new LiveTranscript();
    t.push([...first, said(" Okay.", 2500), END, said(" Okay.", 3000), END, said(" Okay.", 3500), END]);
    t.closeLastRow();
    expect(t.rows()).toHaveLength(1);
    expect(t.rows()[0]!.closed).toBe(true);
    t.push(more);
    expect(t.rows()).toHaveLength(2);
  });

  it("gives the same bubbles on a long call as a full rebuild", () => {
    const long = new LiveTranscript();
    let ms = 0;
    for (let i = 0; i < 400; i++) {
      long.push([
        ...`I need ${i} more pills for the pain.`.split(/(?= )/).map((w, k) => said(k === 0 ? ` ${w}` : w, (ms += 200))),
        translated(` ترجمة ${i}.`),
        END,
      ]);
      if (i % 2 === 1) long.closeLastRow();
      long.rows();
    }
    const rows = long.rows();
    expect(rows).toHaveLength(200);
    expect(new Set(rows.map((r) => r.id)).size).toBe(200);
    // One person the whole time: older parts being stored must not split the bubble.
    expect(joinContinuedRows(rows)).toHaveLength(1);
    expect(rows[7]!.origFinal.trim()).toBe("I need 14 more pills for the pain. I need 15 more pills for the pain.");
    expect(rows[7]!.transFinal.trim()).toBe("ترجمة 14. ترجمة 15.");
  }, 30_000);
});

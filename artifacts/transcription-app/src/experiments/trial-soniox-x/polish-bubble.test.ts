import { describe, expect, it } from "vitest";
import type { Token } from "@soniox/speech-to-text-web";
import { LiveTranscript } from "./live-transcript";
import { CLOSE_BUBBLE_AFTER_MS, shouldCloseBubble, sonioxXPolishKey, withPolish } from "./polish-bubble";
import { attachNonFinalRows } from "./rows-from-tokens";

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
    expect(rows[7]!.origFinal.trim()).toBe("I need 14 more pills for the pain. I need 15 more pills for the pain.");
    expect(rows[7]!.transFinal.trim()).toBe("ترجمة 14. ترجمة 15.");
  });
});

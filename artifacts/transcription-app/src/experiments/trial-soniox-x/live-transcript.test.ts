import { describe, expect, it } from "vitest";
import type { Token } from "@soniox/speech-to-text-web";
import { LiveTranscript } from "./live-transcript";
import { attachNonFinalRows, dropRepeatedAckFinals, rowsFromSonioxTokens } from "./rows-from-tokens";

type Line = [en: string, ar: string];
const LINES: Line[] = [
  ["I need to check the blood pressure tomorrow.", "أحتاج إلى فحص ضغط الدم غدًا."],
  ["Uh, the wound is, um, five millimeters wide.", "آه، الجرح، أمم، بعرض خمسة ملليمترات."],
  ["Okay.", "حسنًا."],
  ["Yes.", "نعم."],
  ["Um.", "أمم."],
  ["Can you come back on Monday morning?", "هل يمكنك العودة صباح الاثنين؟"],
  ["All right.", "حسنًا."],
  ["My number is 215 431 5307, okay?", "رقمي هو 215 431 5307، حسنًا؟"],
];

function seeded(seed: number): () => number {
  let s = seed;
  return () => {
    s = (s * 1103515245 + 12345) % 2147483648;
    return s / 2147483648;
  };
}

function pieces(text: string): string[] {
  return ` ${text}`.split(/(?= )/).flatMap((w) => (w.length > 6 ? [w.slice(0, 4), w.slice(4)] : [w]));
}

function call(turns: number, seed: number, oneSpeakerId = false): Token[] {
  const random = seeded(seed);
  const out: Token[] = [];
  let ms = 0;
  let speaker = "1";
  for (let turn = 0; turn < turns; turn++) {
    if (random() < 0.6) speaker = speaker === "1" ? "2" : "1";
    if (random() < 0.05) ms += 12_000;
    const [en, ar] = LINES[Math.floor(random() * LINES.length)]!;
    const spokeEnglish = speaker === "1";
    for (const text of pieces(spokeEnglish ? en : ar)) {
      ms += 200;
      out.push({
        text,
        start_ms: ms - 200,
        end_ms: ms,
        confidence: 1,
        is_final: true,
        speaker: random() < 0.03 ? undefined : speaker,
        language: spokeEnglish ? "en" : "ar",
        translation_status: "original",
      });
    }
    for (const text of pieces(spokeEnglish ? ar : en)) {
      out.push({
        text,
        confidence: 1,
        is_final: true,
        speaker,
        language: spokeEnglish ? "ar" : "en",
        source_language: spokeEnglish ? "en" : "ar",
        translation_status: "translation",
      });
    }
    out.push({ text: "<end>", confidence: 1, is_final: true });
  }
  return oneSpeakerId ? out.map((token) => (token.speaker ? { ...token, speaker: "1" } : token)) : out;
}

// These replay whole calls many times over, so they need more than the default 5 s.
describe("LiveTranscript", { timeout: 30_000 }, () => {
  it.each([1, 2, 3, 4, 5, 6, 7, 8])("shows exactly what a full rebuild shows (call %i)", (seed) => {
    const tokens = call(600, seed);
    const live = new LiveTranscript();
    for (let i = 0; i < tokens.length; i += 37) {
      live.push(tokens.slice(i, i + 37));
      live.rows();
    }
    const full = rowsFromSonioxTokens(dropRepeatedAckFinals(tokens));
    expect(live.rows()).toEqual(full);
    expect(live.endCount).toBe(600);
  });

  it.each([21, 22, 23, 24, 25, 26, 27, 28, 29, 30])("matches a full rebuild when both people share one speaker id (call %i)", (seed) => {
    const tokens = call(600, seed, true);
    const live = new LiveTranscript();
    for (let i = 0; i < tokens.length; i += 37) {
      live.push(tokens.slice(i, i + 37));
      live.rows();
    }
    expect(live.rows()).toEqual(rowsFromSonioxTokens(dropRepeatedAckFinals(tokens)));
    expect((live as unknown as { recent: Token[] }).recent.length).toBeLessThan(3000);
  });

  it("keeps earlier row ids unique and unchanged as the call grows", () => {
    const tokens = call(900, 11);
    const live = new LiveTranscript();
    live.push(tokens.slice(0, 4000));
    const early = live.rows().slice(0, 50).map((row) => row.id);
    live.push(tokens.slice(4000));
    const ids = live.rows().map((row) => row.id);
    expect(ids.slice(0, 50)).toEqual(early);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("does not slow down as the call reaches three hours", () => {
    const tokens = call(6000, 5);
    const live = new LiveTranscript();
    for (let i = 0; i < tokens.length; i += 400) {
      live.push(tokens.slice(i, i + 400));
      live.rows();
    }
    const partial = [{ text: " hello", confidence: 1, is_final: false, speaker: "1", language: "en" }] as Token[];
    const started = performance.now();
    for (let i = 0; i < 20; i++) {
      live.push(tokens.slice(i, i + 1));
      attachNonFinalRows(live.rows(), partial);
    }
    expect((performance.now() - started) / 20).toBeLessThan(40);
  });
});

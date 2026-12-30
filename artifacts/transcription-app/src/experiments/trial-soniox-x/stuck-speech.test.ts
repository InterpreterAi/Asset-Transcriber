import { describe, expect, it } from "vitest";
import type { Token } from "@soniox/speech-to-text-web";
import { StuckSpeech } from "./stuck-speech";

const tok = (text: string, is_final = true, translated = false) =>
  ({ text, is_final, confidence: 1, speaker: "1", language: "en", translation_status: translated ? "translation" : "original" }) as Token;
const end = tok("<end>");

/** Finals one sentence at a time; returns the sentence number that was judged stuck. */
function stuckAt(sentences: string[], translated = false): number | null {
  const watch = new StuckSpeech();
  for (let i = 0; i < sentences.length; i++) {
    if (watch.push([tok(sentences[i]!, true, translated), end], [], i * 1000)) return i + 1;
  }
  return null;
}

describe("StuckSpeech", () => {
  it.each([[" Okay."], [" نعم."], [" All right."], [" I'm coming."], [" Um."]])("catches Soniox locked on%s", (word) => {
    expect(stuckAt([" How are you today?", ...Array(8).fill(word)])).toBe(6);
  });

  it("catches a loop that drifts between look-alike words", () => {
    expect(stuckAt([" Okay.", " Hmm.", " Okay.", " Okay.", " Hmm."])).toBe(5);
    expect(stuckAt([" حسنًا.", " حسن.", " حسنًا.", " حسنًا.", " حسن."], true)).toBe(5);
  });

  it("leaves real talk alone", () => {
    expect(stuckAt([" Yes.", " Yes.", " Yes.", " No.", " Yes.", " Yes.", " I have pain here.", " Yes."])).toBeNull();
    expect(stuckAt([" Okay.", " How old are you?", " Okay.", " Any allergies to medicine?", " Okay.", " Okay."])).toBeNull();
    expect(stuckAt([" 2025.", " 2025.", " 215.", " 431.", " 5307."])).toBeNull();
  });

  it("does not count a repeated translation when the originals differ", () => {
    const watch = new StuckSpeech();
    const said = [" Okay.", " Fine by me.", " Alright then.", " Good.", " Sure thing.", " Very well."];
    expect(said.some((text, i) => watch.push([tok(text), tok(" حسنًا.", true, true), end], [], i * 1000))).toBe(false);
  });

  it("catches a word that keeps appearing and vanishing without being written", () => {
    const watch = new StuckSpeech();
    const results: boolean[] = [];
    for (let i = 0; i < 5; i++) {
      watch.push([], [tok(" نع", false)], i * 1000);
      results.push(watch.push([], [], i * 1000 + 500));
    }
    expect(results).toEqual([false, false, false, false, true]);
  });

  it("catches a live word that is never written, but not a long live sentence", () => {
    const watch = new StuckSpeech();
    expect(watch.push([], [tok(" نعم", false)], 0)).toBe(false);
    expect(watch.push([], [tok(" نعم", false)], 6_000)).toBe(false);
    expect(watch.push([], [tok(" نعم", false)], 12_000)).toBe(true);
    const talk = new StuckSpeech();
    talk.push([], [tok(" I need to see", false)], 0);
    expect(talk.push([], [tok(" I need to see the doctor", false)], 20_000)).toBe(false);
  });

  it("keeps hiding the looping word on a fresh stream, and counts again", () => {
    const watch = new StuckSpeech();
    for (let i = 0; i < 5; i++) watch.push([tok(" Okay."), end], [], i * 1000);
    watch.restart();
    expect(watch.push([], [], 6000)).toBe(false);
    expect(watch.hidesLive([tok(" Ok", false)])).toBe(true);
    expect(watch.hidesLive([tok(" صباح", false)])).toBe(false);
    watch.push([tok(" صباح الخير."), end], [], 7000);
    expect(watch.hidesLive([tok(" Okay", false)])).toBe(false);
  });

  it("never shows a live copy that the transcript will hide", () => {
    const watch = new StuckSpeech();
    watch.push([tok(" Okay."), end], [], 0);
    expect(watch.hidesLive([tok(" Okay", false)])).toBe(false);
    watch.push([tok(" Okay."), end], [], 1000);
    expect(watch.hidesLive([tok(" Ok", false)])).toBe(true);
    expect(watch.hidesLive([tok(" Okay", false)])).toBe(true);
    expect(watch.hidesLive([tok(" Okay, take two", false)])).toBe(false);
    expect(watch.hidesLive([tok(" لا", false)])).toBe(false);
    watch.push([tok(" Take two pills."), end], [], 2000);
    expect(watch.hidesLive([tok(" Okay", false)])).toBe(false);
  });
});

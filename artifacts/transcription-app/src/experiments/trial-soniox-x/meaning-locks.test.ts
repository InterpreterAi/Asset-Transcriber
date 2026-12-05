import { describe, expect, it } from "vitest";
import { applyFaithfulMeaningFixes, meaningLockPinPairs } from "./meaning-locks";

describe("applyFaithfulMeaningFixes", () => {
  it("does not turn dialect sexual Arabic into eat", () => {
    const orig =
      "بس ما كانش هينفع إن إحنا نتكلم، ولا نلعب، بس هي كانت عايزة تتناك.";
    const trans =
      "But it wouldn't be possible for us to talk, or to play, but she wanted to eat.";
    const out = applyFaithfulMeaningFixes(orig, trans);
    expect(out).toMatch(/get fucked/i);
    expect(out).not.toMatch(/\beat\b/i);
    expect(out).toContain("talk");
    expect(out).toContain("play");
  });

  it("does not rewrite an original that said eat", () => {
    expect(applyFaithfulMeaningFixes("She wanted to eat.", "أرادت أن تأكل.")).toBe(
      "أرادت أن تأكل.",
    );
  });

  it("leaves an informal English translation as Soniox wrote it", () => {
    const trans = "إيه اللي تقصده يا أسطى؟";
    expect(applyFaithfulMeaningFixes("What the fuck do you mean, bro?", trans)).toBe(trans);
  });

  it("does not rewrite Arabic originals into فصحى", () => {
    const orig = "هل تسمعني جيدًا؟ نعم، أه طبعًا، أنا كنت بتكلم معها";
    const trans = "Can you hear me clearly? Yes, of course, I was talking to her";
    expect(applyFaithfulMeaningFixes(orig, trans)).toBe(trans);
  });

  it("leaves a dialect Arabic translation as Soniox wrote it", () => {
    const trans = "إيه، أنا كنت بتكلم معها النهارده ومش هينفع كده يا أسطى.";
    expect(
      applyFaithfulMeaningFixes(
        "Can you hear me clearly? I was talking to her today and that will not work.",
        trans,
      ),
    ).toBe(trans);
  });

  it("treats I will come as arrival, not orgasm", () => {
    const out = applyFaithfulMeaningFixes("I will come.", "يصل إلى النشوة");
    expect(out).toBe("سأأتي");
    expect(out).not.toMatch(/النشوة/);
  });

  it("keeps cum as النشوة when the translation guessed arrival", () => {
    expect(applyFaithfulMeaningFixes("cum", "سأأتي")).toBe("النشوة");
  });

  it("does not turn a real arrival translation into النشوة", () => {
    expect(applyFaithfulMeaningFixes("I will come tomorrow.", "سأأتي غدًا.")).toBe("سأأتي غدًا.");
  });

  it("leaves a dialect Arabic translation of dialect Arabic as Soniox wrote it", () => {
    const orig = "أنا كنت بتكلم معها وهي قالت لي لا مش هينفع كده";
    const trans = "شو يعني ليش هيك ما بصير يا أسطى";
    expect(applyFaithfulMeaningFixes(orig, trans)).toBe(trans);
    expect(orig).toContain("بتكلم");
  });
});

describe("meaningLockPinPairs", () => {
  it("is one-way on Arabic pairs and empty otherwise", () => {
    const ar = meaningLockPinPairs("en", "ar");
    expect(ar.some((p) => p.source === "تتناك" && p.target.includes("fuck"))).toBe(true);
    expect(ar.some((p) => p.source.includes("fuck") && p.target === "تتناك")).toBe(false);
    expect(meaningLockPinPairs("en", "de")).toEqual([]);
  });
});

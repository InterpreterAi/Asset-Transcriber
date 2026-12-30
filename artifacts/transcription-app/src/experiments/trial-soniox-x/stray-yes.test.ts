import { describe, expect, it } from "vitest";
import { withoutStrayYes } from "./stray-yes";

const orig = (text: string) => withoutStrayYes({ orig: text, trans: "" }).orig;

describe("a lone نعم that nobody said", () => {
  it("is taken out of both columns after the speaker's own statement", () => {
    expect(
      withoutStrayYes({ orig: " لما أقيس الضغط، يطلع جدًا طبيعي. نعم.", trans: " When I measure it, it comes out very normal. Yes." }),
    ).toEqual({ orig: " لما أقيس الضغط، يطلع جدًا طبيعي.", trans: " When I measure it, it comes out very normal." });
    expect(
      withoutStrayYes({ orig: "ما عملت أي جهد. نعم. بس نايمة على السرير.", trans: "I made no effort. Yes. Just lying in bed." }),
    ).toEqual({ orig: "ما عملت أي جهد. بس نايمة على السرير.", trans: "I made no effort. Just lying in bed." });
  });

  it("is taken out when the rewrite glued its translation on", () => {
    expect(withoutStrayYes({ orig: "كل شي يرجع طبيعي. نعم.", trans: "Everything returns to normal, yes." }).trans).toBe("Everything returns to normal.");
  });

  it.each([
    "نعم.",
    "نعم. نعم.",
    "نعم، عندي طبيب أخصائي.",
    "من أمس، نعم. ومن أسوق السيارة، نعم، من آخذ شاور، نعم.",
    "هل عندك ألم في الصدر؟ نعم.",
    "هل عندك ألم في الصدر. نعم.",
    "تأخذ الدواء مرتين، صح. نعم.",
    "شكرًا لك. نعم.",
    "Do you feel dizzy at all. نعم.",
    "وقال لي الدكتور ما في داعي. نعم، شالوه بعدين.",
    "وقال لي الدكتور ما في داعي. لا.",
  ])("keeps every word of: %s", (text) => {
    expect(orig(text)).toBe(text);
  });

  it("keeps the translation of a real yes in the same bubble", () => {
    expect(
      withoutStrayYes({ orig: "نعم. عندي ألم شديد بالصدر. نعم.", trans: "Yes. I have severe chest pain. Yes." }).trans,
    ).toBe("Yes. I have severe chest pain.");
    expect(withoutStrayYes({ orig: "نعم. عندي ألم شديد بالصدر. نعم.", trans: "Yes. I have severe chest pain." }).trans).toBe("Yes. I have severe chest pain.");
  });
});

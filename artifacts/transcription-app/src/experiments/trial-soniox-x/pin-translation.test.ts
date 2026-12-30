import { describe, expect, it } from "vitest";
import { displayPinPairs } from "./interpreter-glossary";
import { applyExactGlossaryPins } from "./pin-translation";
import { glossaryForPolishLine } from "./polish-bubble";

const SONO = { source: "Sonogram", target: "تصوير بالموجات فوق الصوتية" };
const WBV = { source: "WBV", target: "مؤشر كريات الدم البيضاء" };
const MRI = { source: "MRI", target: "تصوير بالرنين المغناطيسي" };

describe("exact glossary pins", () => {
  it("replaces an English echo with the exact Arabic term", () => {
    const out = applyExactGlossaryPins(
      "Sure, but you're going to need to do a Sonogram.",
      "أكيد، لكنك ستحتاج إلى إجراء تصوير صوتي Sonogram.",
      [SONO],
    );
    expect(out).toContain("تصوير بالموجات فوق الصوتية");
    expect(out).not.toMatch(/Sonogram/i);
  });

  it("does not leave WBV in the Arabic translation", () => {
    const out = applyExactGlossaryPins(
      "Oh yeah, how about her WBV?",
      "آه نعم، ماذا عن مؤشر كريات الدم البيضاء WBV لديها؟",
      [WBV],
    );
    expect(out).toContain("مؤشر كريات الدم البيضاء");
    expect(out).not.toMatch(/\bWBV\b/);
  });

  it("uses the exact target when the original is only that term", () => {
    expect(applyExactGlossaryPins("Sonogram", "تصوير صوتي", [SONO])).toBe(SONO.target);
    expect(applyExactGlossaryPins("MRI", "أشعة", [MRI])).toBe(MRI.target);
  });

  it("pins Arabic original to the English term", () => {
    const out = applyExactGlossaryPins(
      "تصوير بالموجات فوق الصوتية",
      "an ultrasound scan",
      [{ source: "تصوير بالموجات فوق الصوتية", target: "Sonogram" }],
    );
    expect(out).toBe("Sonogram");
  });

  it("does not rewrite the translation when the original never said the term", () => {
    const out = applyExactGlossaryPins(
      "She needs to rest today.",
      "إنها تحتاج إلى الراحة اليوم.",
      [SONO, MRI],
    );
    expect(out).toBe("إنها تحتاج إلى الراحة اليوم.");
  });

  it("replaces an English echo with the exact Spanish term", () => {
    const sonoEs = { source: "Sonogram", target: "ecografía" };
    const out = applyExactGlossaryPins(
      "You're going to need a Sonogram.",
      "Va a necesitar una ecografía Sonogram.",
      [sonoEs],
    );
    expect(out).toContain("ecografía");
    expect(out).not.toMatch(/Sonogram/i);
  });

  it("pins Spanish original to the English term", () => {
    expect(
      applyExactGlossaryPins("ecografía", "an ultrasound scan", [
        { source: "ecografía", target: "Sonogram" },
      ]),
    ).toBe("Sonogram");
  });

  it("replaces an English echo with the exact Polish term", () => {
    const sonoPl = { source: "Sonogram", target: "ultrasonografia" };
    const out = applyExactGlossaryPins(
      "You're going to need a Sonogram.",
      "Będzie pani potrzebować Sonogram.",
      [sonoPl],
    );
    expect(out).toContain("ultrasonografia");
    expect(out).not.toMatch(/Sonogram/i);
  });

  it("never replaces another word in the line with the glossary term", () => {
    const pairs = displayPinPairs("en", "ar", []);
    const lines: [string, string][] = [
      ["Do you still get chest pain, and does that just happen when you're constipated, or other times?", "هل لا يزال يصيبك ألم في الصدر، وهل يحدث ذلك فقط عندما تكون مصابًا بالإمساك، أم في أوقات أخرى؟"],
      ["Does that happen when you're walking, or just when you're constipated?", "هل يحدث ذلك عندما تمشي، أم فقط عندما تكون مصابًا بالإمساك؟"],
      ["When you took it, did it lower your blood pressure?", "عندما تناولته، هل خفض ضغط دمك؟"],
      ["يعني يكون ارتفاع مع دقات القلب، لما أقعد يطلع كله نورمال.", "There's an increase with my heart rate, and when I sit it all goes back to normal."],
      ["لما يكون عندي إمساك شديد والمعدة بطيئة", "When I have severe constipation and my stomach is slow"],
    ];
    for (const [original, translation] of lines) {
      expect(applyExactGlossaryPins(original, translation, pairs)).toBe(translation);
    }
  });

  it("does not offer an Arabic word's wrong meaning, but keeps the user's own terms", () => {
    const said = (line: string, own: { term: string; translation: string; sourceLanguage: string; targetLanguage: string }[] = []) =>
      glossaryForPolishLine(line, displayPinPairs("en", "ar", own)).map((p) => p.target);
    expect(said("عندي إمساك شديد وضيق بالتنفس")).toEqual([]);
    expect(said("هذا نفس الكريم")).toEqual([]);
    expect(said("ماذا عن المريء؟")).toEqual(["Esophagus"]);
    expect(said("I will send you for a different kind of test.")).toEqual([]);
    expect(said("Any hearing loss, or meningitis?")).toEqual([]);
    expect(said("Are you constipated?")).toEqual(["مصاب بالإمساك"]);
    expect(said("عندي إمساك شديد", [{ term: "إمساك", translation: "constipation", sourceLanguage: "ar", targetLanguage: "en" }])).toEqual(["constipation"]);
  });

  it("does not steal appendix when the original also said الزائدة الدودية", () => {
    const pairs = [
      { source: "المريء", target: "Esophagus" },
      { source: "الزائدة الدودية", target: "Appendix" },
    ];
    const out = applyExactGlossaryPins(
      "المريء والزائدة الدودية",
      "the esophagus and the appendix",
      pairs,
    );
    expect(out).toMatch(/esophagus/i);
    expect(out).toMatch(/appendix/i);
  });
});

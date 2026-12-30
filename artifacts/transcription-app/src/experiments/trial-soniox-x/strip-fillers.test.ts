import { describe, expect, it } from "vitest";
import { stripSpokenFillers, stripTranslatedFillers } from "./strip-fillers";

describe("stripSpokenFillers", () => {
  it.each([
    ["Uh, I need to, um, check my appointment.", "I need to check my appointment."],
    ["Um. The wound is 5 mm.", "The wound is 5 mm."],
    ["Um, the wound hurts.", "The wound hurts."],
    ["Thank you. Uhm, um, that is right.", "Thank you. That is right."],
    ["I take aspirin, uh, ibuprofen.", "I take aspirin, ibuprofen."],
    ["It is 5 uh, 10.", "It is 5, 10."],
    ["I need it, um.", "I need it."],
    ["So uh... I left.", "So I left."],
    ["Hmm.", ""],
    ["Ah, I need to check my appointment.", "I need to check my appointment."],
    [" um, the leg", " the leg"],
  ])("removes fillers: %s", (input, expected) => {
    expect(stripSpokenFillers(input, ["en"])).toBe(expected);
  });

  it.each([
    "Uh-huh, that is right.",
    "Uh huh, that is right.",
    "Mm-hmm. Mhm. Mm hmm.",
    "Uh-oh. Oh, okay. Ah! My leg. Ouch.",
    "It is 5 mm by 12 mm.",
    "The umbrella, the uhlan, a human drum.",
    "Yes, yes. No. Okay.",
  ])("keeps words that mean something: %s", (input) => {
    expect(stripSpokenFillers(input, ["en"])).toBe(input);
  });

  it("keeps um where it is a word", () => {
    expect(stripSpokenFillers("Eu tenho um filho.", ["pt"])).toBe("Eu tenho um filho.");
    expect(stripSpokenFillers("Es geht um das Kind, äh, morgen.", ["de"])).toBe("Es geht um das Kind, morgen.");
  });

  it("handles Arabic without touching آه (yes) or أم (or, mother)", () => {
    for (const real of ["آه، عطتنيها 100.", "نعم أم لا.", "أم أحمد هنا.", "الأمم المتحدة.", "ممكن أدخل؟"]) {
      expect(stripSpokenFillers(real, ["ar"])).toBe(real);
    }
    expect(stripSpokenFillers("أممم، عندي موعد.", ["ar"])).toBe("عندي موعد.");
    expect(stripSpokenFillers("أمم، عندي موعد.", ["ar"])).toBe("عندي موعد.");
    expect(stripSpokenFillers("همم. هم هنا.", ["ar"])).toBe("هم هنا.");
  });

  it("removes a mid-sentence آه but keeps one that answers", () => {
    expect(stripSpokenFillers("آه، غيرنا العنوان، ولكن أنا يمكن، آه، سمعت في القانون، آه، من الممكن.", ["ar"])).toBe(
      "آه، غيرنا العنوان، ولكن أنا يمكن، سمعت في القانون، من الممكن.",
    );
    expect(stripSpokenFillers("نعم. آه، صح. آه.", ["ar"])).toBe("نعم. آه، صح. آه.");
  });

  it("handles other languages", () => {
    expect(stripSpokenFillers("Eh, tengo una cita.", ["es"])).toBe("Tengo una cita.");
    expect(stripSpokenFillers("Te duele, ¿eh?", ["es"])).toBe("Te duele, ¿eh?");
    expect(stripSpokenFillers("Euh, je suis malade.", ["fr"])).toBe("Je suis malade.");
    expect(stripSpokenFillers("えーと、頭が痛いです。", ["ja"])).toBe("頭が痛いです。");
  });
});

describe("stripTranslatedFillers", () => {
  it("removes the translated filler Soniox really sent", () => {
    expect(
      stripTranslatedFillers("I need to check my appointment.", "آه، أحتاج إلى، أمم، التأكد من موعدي.", "ar"),
    ).toBe("أحتاج إلى التأكد من موعدي.");
  });

  it("removes hmm as Soniox writes it in Arabic", () => {
    expect(stripTranslatedFillers("That is right.", "هذا صحيح. همم. همم.", "ar").trim()).toBe("هذا صحيح.");
  });

  it("keeps آه when the speaker also said ouch", () => {
    expect(stripTranslatedFillers("Ouch, my leg.", "آه، ساقي.", "ar")).toBe("آه، ساقي.");
  });
});

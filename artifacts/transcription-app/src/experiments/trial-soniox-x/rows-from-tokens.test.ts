import { describe, expect, it } from "vitest";
import type { Token } from "@soniox/speech-to-text-web";
import { attachNonFinalRows, dropRepeatedAckFinals, rowsFromSonioxTokens, snapshotLinesFromSonioxXRows, ROW_STRIPE_COLOR_CLASSES, stripeClassesForRows, stripeSlotKey } from "./rows-from-tokens";

function tok(partial: Partial<Token> & Pick<Token, "text"> & { source_language?: string }): Token {
  return {
    confidence: 1,
    is_final: true,
    ...partial,
  };
}

describe("fillers", () => {
  const en = (text: string, extra: Partial<Token> = {}) =>
    tok({ text, speaker: "1", language: "en", translation_status: "original", ...extra });
  const ar = (text: string, extra: Partial<Token> = {}) =>
    tok({ text, speaker: "1", language: "ar", translation_status: "translation", source_language: "en", ...extra } as Token);

  it("removes a filler split across Soniox pieces, in both columns", () => {
    const rows = rowsFromSonioxTokens([
      en(" U"), en("m,"), en(" the"), en(" wound"), en(" hurts."),
      ar(" أم"), ar("م"), ar("،"), ar(" الجرح"), ar(" يؤلم."),
      tok({ text: "<end>" }),
    ]);
    expect(rows.map((row) => [row.origFinal.trim(), row.transFinal.trim()])).toEqual([["The wound hurts.", "الجرح يؤلم."]]);
  });

  it("opens no bubble for a bare um, and keeps the next real answer", () => {
    const rows = rowsFromSonioxTokens([
      en("Okay."), ar("حسنًا."), tok({ text: "<end>" }),
      en(" Um.", { speaker: "2" }), ar(" أمم.", { speaker: "2" }), tok({ text: "<end>" }),
      en(" Okay.", { speaker: "1" }), ar(" حسنًا."), tok({ text: "<end>" }),
    ]);
    expect(rows.map((row) => row.origFinal.trim())).toEqual(["Okay.", "Okay."]);
  });

  it("does not flash a live um or its translation", () => {
    const done = rowsFromSonioxTokens([en("Hello there."), ar("مرحبًا.")]);
    for (const live of [[en(" U", { is_final: false })], [en(" Um,", { is_final: false })], [ar(" أمم،", { is_final: false })]]) {
      const shown = attachNonFinalRows(done, live);
      expect(shown.map((row) => `${row.origFinal}${row.origPartial}`.trim())).toEqual(["Hello there."]);
      expect(shown.map((row) => `${row.transFinal}${row.transPartial}`.trim())).toEqual(["مرحبًا."]);
    }
  });
});

describe("one speaker id for two people", () => {
  const say = (lang: string, text: string, translation?: string): Token[] => {
    const other = lang === "en" ? "ar" : "en";
    return [
      ...text.split(/(?= )/).map((piece) => tok({ text: piece, speaker: "1", language: lang, translation_status: "original" })),
      ...(translation ? [tok({ text: translation, speaker: "1", language: other, source_language: lang, translation_status: "translation" })] : []),
    ];
  };
  const end = tok({ text: "<end>" });
  const shown = (tokens: Token[]) => rowsFromSonioxTokens(tokens).map((row) => [row.origFinal.trim(), row.transFinal.trim()]);

  it("splits English and Arabic turns, each with its own translation", () => {
    expect(shown([
      ...say("en", " Okay.", " حسنًا."), end,
      ...say("ar", " صباح النور، تفضلي.", " Good morning, go ahead."), end,
      ...say("en", " Okay. First of all, I'm asking how the family's doing.", " حسنًا. أولًا، أسأل عن حال العائلة."), end,
      ...say("ar", " الحمد لله، عائلتي بخير. شكرا لسؤاله.", " Praise be to God, my family is well."), end,
      ...say("en", " Okay. That's good.", " حسنًا. هذا جيد."), end,
    ])).toEqual([
      ["Okay.", "حسنًا."],
      ["صباح النور، تفضلي.", "Good morning, go ahead."],
      ["Okay. First of all, I'm asking how the family's doing.", "حسنًا. أولًا، أسأل عن حال العائلة."],
      ["الحمد لله، عائلتي بخير. شكرا لسؤاله.", "Praise be to God, my family is well."],
      ["Okay. That's good.", "حسنًا. هذا جيد."],
    ]);
  });

  it("does not chop a sentence that borrows a few words", () => {
    expect(shown([
      ...say("ar", " عندي"), ...say("en", " blood pressure"), ...say("ar", " عالي من زمان."), end,
      ...say("en", " Medicaid"), ...say("ar", " بتاعي وقف الشهر ده."), end,
    ])).toHaveLength(1);
  });

  it("keeps an um and its translation off the other person's older line", () => {
    expect(shown([
      ...say("en", " How is your family doing today?", " كيف حال عائلتك اليوم؟"), end,
      ...say("ar", " الحمد لله، عائلتي بخير.", " Thank God, my family is well."), end,
      ...say("en", " Um.", " أمم."), end,
    ])).toEqual([
      ["How is your family doing today?", "كيف حال عائلتك اليوم؟"],
      ["الحمد لله، عائلتي بخير.", "Thank God, my family is well."],
    ]);
  });
});

describe("rowsFromSonioxTokens", () => {
  it("pairs original and translation tokens on one row", () => {
    const rows = rowsFromSonioxTokens([
      tok({ text: "Hello ", speaker: "1", language: "en", translation_status: "original" }),
      tok({ text: "world", speaker: "1", language: "en", translation_status: "original" }),
      tok({ text: "مرحبا ", speaker: "1", language: "ar", translation_status: "translation" }),
      tok({ text: "بالعالم", speaker: "1", language: "ar", translation_status: "translation" }),
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.origFinal).toBe("Hello world");
    expect(rows[0]?.transFinal).toBe("مرحبا بالعالم");
  });

  it("concatenates Soniox pieces without inserting spaces", () => {
    const rows = rowsFromSonioxTokens([
      tok({ text: "flav", speaker: "1", language: "en", translation_status: "original" }),
      tok({ text: "ored", speaker: "1", language: "en", translation_status: "original" }),
      tok({ text: " mold", speaker: "1", language: "en", translation_status: "original" }),
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.origFinal).toBe("flavored mold");
  });

  it("keeps the same speaker on one bubble across <end> (spelling and phone numbers must not chop)", () => {
    const rows = rowsFromSonioxTokens([
      tok({ text: "Sure. It's 215 4.", speaker: "1", language: "en", translation_status: "original" }),
      tok({ text: "أكيد. هو 215 4.", speaker: "1", language: "ar", translation_status: "translation" }),
      tok({ text: "<end>", speaker: "1" }),
      tok({ text: " 31.", speaker: "1", language: "en", translation_status: "original" }),
      tok({ text: " 31.", speaker: "1", language: "ar", translation_status: "translation" }),
      tok({ text: "<end>", speaker: "1" }),
      tok({ text: " 5307.", speaker: "1", language: "en", translation_status: "original" }),
      tok({ text: " 5307.", speaker: "1", language: "ar", translation_status: "translation" }),
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.origFinal).toBe("Sure. It's 215 4. 31. 5307.");
    expect(rows[0]?.transFinal).toBe("أكيد. هو 215 4. 31. 5307.");
  });

  it("opens a new bubble after a 10s same-speaker pause, not a short pause", () => {
    const shortPause = rowsFromSonioxTokens([
      tok({
        text: "First clip",
        speaker: "1",
        language: "en",
        translation_status: "original",
        start_ms: 0,
        end_ms: 800,
      }),
      tok({
        text: "Still same",
        speaker: "1",
        language: "en",
        translation_status: "original",
        start_ms: 6200,
        end_ms: 7000,
      }),
    ]);
    expect(shortPause).toHaveLength(1);
    expect(shortPause[0]?.origFinal).toBe("First clipStill same");

    const longPause = rowsFromSonioxTokens([
      tok({
        text: "First clip",
        speaker: "1",
        language: "en",
        translation_status: "original",
        start_ms: 0,
        end_ms: 800,
      }),
      tok({
        text: "Next clip",
        speaker: "1",
        language: "en",
        translation_status: "original",
        start_ms: 11200,
        end_ms: 12000,
      }),
    ]);
    expect(longPause).toHaveLength(2);
    expect(longPause[0]?.origFinal).toBe("First clip");
    expect(longPause[1]?.origFinal).toBe("Next clip");
  });

  it("opens a new bubble when the same speaker id switches from Arabic to English", () => {
    const rows = rowsFromSonioxTokens([
      tok({ text: "لازم زوجي لسه هنا. ", speaker: "1", language: "ar", translation_status: "original" }),
      tok({ text: "My husband still has to be here. ", speaker: "1", language: "en", translation_status: "translation" }),
      tok({ text: "So can you send it to us?", speaker: "1", language: "en", translation_status: "original" }),
      tok({ text: "فهل يمكنكِ إرسالها لنا؟", speaker: "1", language: "ar", translation_status: "translation" }),
    ]);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ origFinal: "لازم زوجي لسه هنا. ", origLang: "ar", transFinal: "My husband still has to be here. " });
    expect(rows[1]).toMatchObject({ origFinal: "So can you send it to us?", origLang: "en", transFinal: "فهل يمكنكِ إرسالها لنا؟" });
  });

  it("splits a long mixed turn by language, without a bubble for an uh or a single word", () => {
    const rows = rowsFromSonioxTokens([
      tok({ text: "Uh, my friend. In, uh, ", speaker: "1", language: "en", translation_status: "original" }),
      tok({ text: "العنوان", speaker: "1", language: "ar", translation_status: "original" }),
      tok({ text: " معلش، يا ابني.", speaker: "1", language: "ar", translation_status: "original" }),
      tok({ text: " Uh, ", speaker: "1", language: "en", translation_status: "original" }),
      tok({ text: "العنوان", speaker: "1", language: "ar", translation_status: "original" }),
      tok({ text: " ll 280", speaker: "1", language: "en", translation_status: "original" }),
      tok({ text: " Fern Street. First Health. Uh, 11375.", speaker: "1", language: "en", translation_status: "original" }),
    ]);
    expect(rows.map((row) => row.origFinal.trim())).toEqual([
      "My friend. In",
      "العنوان معلش، يا ابني. العنوان",
      "ll 280 Fern Street. First Health. 11375.",
    ]);
  });

  it("puts each translation on the bubble of its own language", () => {
    const rows = rowsFromSonioxTokens([
      tok({ text: "How much was there?", speaker: "1", language: "en", translation_status: "original" }),
      tok({ text: "كم كان المبلغ؟", speaker: "1", language: "ar", translation_status: "translation", source_language: "en" }),
      tok({ text: "<end>", speaker: "1" }),
      tok({ text: "عشرة آلاف. ", speaker: "2", language: "ar", translation_status: "original" }),
      tok({ text: "Ten thousand. ", speaker: "2", language: "en", translation_status: "translation", source_language: "ar" }),
      tok({ text: "She gave me cash.", speaker: "2", language: "en", translation_status: "original" }),
      tok({ text: "أعطتني نقدًا.", speaker: "2", language: "ar", translation_status: "translation", source_language: "en" }),
    ]);
    expect(rows.map((row) => [row.origFinal.trim(), row.transFinal.trim()])).toEqual([
      ["How much was there?", "كم كان المبلغ؟"],
      ["عشرة آلاف.", "Ten thousand."],
      ["She gave me cash.", "أعطتني نقدًا."],
    ]);

    const reverse = rowsFromSonioxTokens([
      tok({ text: "لازم أروح.", speaker: "2", language: "ar", translation_status: "original" }),
      tok({ text: "I have to go.", speaker: "2", language: "en", translation_status: "translation", source_language: "ar" }),
      tok({ text: "<end>", speaker: "2" }),
      tok({ text: "Okay, wait. ", speaker: "1", language: "en", translation_status: "original" }),
      tok({ text: "العنوان هنا.", speaker: "1", language: "ar", translation_status: "original" }),
      tok({ text: "حسنًا، انتظر. ", speaker: "1", language: "ar", translation_status: "translation", source_language: "en" }),
      tok({ text: "The address is here.", speaker: "1", language: "en", translation_status: "translation", source_language: "ar" }),
    ]);
    expect(reverse.map((row) => [row.origFinal.trim(), row.transFinal.trim()])).toEqual([
      ["لازم أروح.", "I have to go."],
      ["Okay, wait.", "حسنًا، انتظر."],
      ["العنوان هنا.", "The address is here."],
    ]);
  });

  it("puts a late translation on its own original, not on the newer row", () => {
    const rows = rowsFromSonioxTokens([
      tok({ text: "What bills were you given?", speaker: "1", language: "en", translation_status: "original" }),
      tok({ text: " آه، عطتنيها 100.", speaker: "1", language: "ar", translation_status: "original" }),
      tok({ text: "أي أوراق نقدية أُعطيتِ؟", speaker: "1", language: "ar", translation_status: "translation" }),
      tok({ text: "Oh, she gave it to me in 100s.", speaker: "1", language: "en", translation_status: "translation" }),
    ]);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ origLang: "en", transFinal: "أي أوراق نقدية أُعطيتِ؟" });
    expect(rows[1]).toMatchObject({ origLang: "ar", transFinal: "Oh, she gave it to me in 100s." });
  });

  it("keeps a digit row's translation on that row, not the previous sentence", () => {
    const rows = rowsFromSonioxTokens([
      tok({ text: "لا.", speaker: "1", language: "ar", translation_status: "original" }),
      tok({ text: "No.", speaker: "1", language: "en", translation_status: "translation", source_language: "ar" }),
      tok({ text: "28.", speaker: "2", language: "en", translation_status: "original" }),
      tok({ text: "28.", speaker: "2", language: "ar", translation_status: "translation", source_language: "en" }),
    ]);
    expect(rows.map((r) => [r.origFinal, r.transFinal])).toEqual([
      ["لا.", "No."],
      ["28.", "28."],
    ]);
  });

  it("does not split a word when language id flips on the last letter", () => {
    const rows = rowsFromSonioxTokens([
      tok({ text: "البن", speaker: "1", language: "ar", translation_status: "original" }),
      tok({ text: "ك", speaker: "2", language: "en", translation_status: "original" }),
      tok({ text: " the bank", speaker: "1", language: "en", translation_status: "translation", source_language: "ar" }),
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.origFinal).toBe("البنك");
    expect(rows[0]?.transFinal).toBe(" the bank");
  });

  it("does not switch language on digits or punctuation alone", () => {
    const rows = rowsFromSonioxTokens([
      tok({ text: "عطتني", speaker: "1", language: "ar", translation_status: "original" }),
      tok({ text: " 100", speaker: "1", language: "en", translation_status: "original" }),
      tok({ text: "،", speaker: "1", language: "en", translation_status: "original" }),
      tok({ text: " 100.", speaker: "1", language: "en", translation_status: "original" }),
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.origFinal).toBe("عطتني 100، 100.");
  });

  it("gives Okay between Arabic turns its own bubble, each with its own translation", () => {
    const rows = rowsFromSonioxTokens([
      tok({ text: "أنا هترجم كل حاجة. ", speaker: "1", language: "ar", translation_status: "original" }),
      tok({ text: "I will translate everything. ", speaker: "1", language: "en", translation_status: "translation" }),
      tok({ text: "<end>", speaker: "1" }),
      tok({ text: "Okay.", speaker: "1", language: "en", translation_status: "original" }),
      tok({ text: "حسنًا.", speaker: "1", language: "ar", translation_status: "translation" }),
      tok({ text: "<end>", speaker: "1" }),
      tok({ text: "بس أنتم اتكلموا عادي.", speaker: "1", language: "ar", translation_status: "original" }),
      tok({ text: "But you guys speak normally.", speaker: "1", language: "en", translation_status: "translation" }),
    ]);
    expect(rows.map((row) => [row.origFinal.trim(), row.transFinal.trim()])).toEqual([
      ["أنا هترجم كل حاجة.", "I will translate everything."],
      ["Okay.", "حسنًا."],
      ["بس أنتم اتكلموا عادي.", "But you guys speak normally."],
    ]);
  });

  it("keeps a short Okay from the other speaker on that speaker", () => {
    const rows = rowsFromSonioxTokens([
      tok({ text: "أنا هترجم كل حاجة. ", speaker: "1", language: "ar", translation_status: "original" }),
      tok({ text: "Okay.", speaker: "2", language: "en", translation_status: "original" }),
      tok({ text: " بس أنتم اتكلموا عادي.", speaker: "1", language: "ar", translation_status: "original" }),
    ]);
    expect(rows).toHaveLength(3);
    expect(rows.map((r) => r.speaker)).toEqual(["1", "2", "1"]);
    expect(rows[1]?.origFinal).toBe("Okay.");
  });

  it("keeps a patient's yes or no in its own bubble when the doctor continues", () => {
    const rows = rowsFromSonioxTokens([
      tok({ text: "Are you comfortable? ", speaker: "1", language: "en", translation_status: "original" }),
      tok({ text: "Yes. ", speaker: "2", language: "en", translation_status: "original" }),
      tok({ text: "Like that? ", speaker: "1", language: "en", translation_status: "original" }),
      tok({ text: "Okay. ", speaker: "2", language: "en", translation_status: "original" }),
      tok({ text: "Do you want another pillow or anything? ", speaker: "1", language: "en", translation_status: "original" }),
      tok({ text: "No. ", speaker: "2", language: "en", translation_status: "original" }),
      tok({ text: "All right. Perfect.", speaker: "1", language: "en", translation_status: "original" }),
    ]);
    expect(rows.map((r) => [r.speaker, r.origFinal])).toEqual([
      ["1", "Are you comfortable? "],
      ["2", "Yes. "],
      ["1", "Like that? "],
      ["2", "Okay. "],
      ["1", "Do you want another pillow or anything? "],
      ["2", "No. "],
      ["1", "All right. Perfect."],
    ]);
  });

  it("keeps an English word inside Arabic in the same speaker bubble", () => {
    const rows = rowsFromSonioxTokens([
      tok({ text: "ابعتيلي على ", speaker: "1", language: "ar", translation_status: "original" }),
      tok({ text: "WhatsApp", speaker: "1", language: "en", translation_status: "original" }),
      tok({ text: " دلوقتي.", speaker: "1", language: "ar", translation_status: "original" }),
      tok({ text: "Send it to me on WhatsApp now.", speaker: "1", language: "en", translation_status: "translation" }),
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.origFinal).toBe("ابعتيلي على WhatsApp دلوقتي.");
    expect(rows[0]?.transFinal).toBe("Send it to me on WhatsApp now.");
  });

  it("keeps the same speaker together on every pair (EN↔ES)", () => {
    const rows = rowsFromSonioxTokens([
      tok({ text: "Mándamelo por ", speaker: "1", language: "es", translation_status: "original" }),
      tok({ text: "Send it to me by ", speaker: "1", language: "en", translation_status: "translation" }),
      tok({ text: "I need the email now.", speaker: "1", language: "en", translation_status: "original" }),
      tok({ text: "Necesito el correo ahora.", speaker: "1", language: "es", translation_status: "translation" }),
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.origFinal).toBe("Mándamelo por I need the email now.");
    expect(rows[0]?.transFinal).toBe("Send it to me by Necesito el correo ahora.");
  });

  it("does not rewind later speech onto an older bubble after a speaker change", () => {
    const rows = rowsFromSonioxTokens([
      tok({ text: "I forgot how to write code.", speaker: "1", language: "en", translation_status: "original" }),
      tok({ text: "نسيت", speaker: "1", language: "ar", translation_status: "translation" }),
      tok({ text: "Hear me out. Claude for coding.", speaker: "2", language: "en", translation_status: "original" }),
      tok({ text: "اسمعني", speaker: "2", language: "ar", translation_status: "translation" }),
    ]);
    expect(rows).toHaveLength(2);
    expect(rows[0]?.origFinal).toBe("I forgot how to write code.");
    expect(rows[0]?.transFinal).toBe("نسيت");
    expect(rows[1]?.origFinal).toBe("Hear me out. Claude for coding.");
    expect(rows[1]?.transFinal).toBe("اسمعني");
  });

  it("opens a new row when a new speaker talks (same language)", () => {
    const rows = rowsFromSonioxTokens([
      tok({ text: "Hi", speaker: "1", language: "en", translation_status: "original" }),
      tok({ text: "Bye", speaker: "2", language: "en", translation_status: "original" }),
    ]);
    expect(rows).toHaveLength(2);
    expect(rows[0]?.origFinal).toBe("Hi");
    expect(rows[1]?.origFinal).toBe("Bye");
  });

  it("opens a new row when a new speaker talks (different language)", () => {
    const rows = rowsFromSonioxTokens([
      tok({ text: "Hi", speaker: "1", language: "en", translation_status: "original" }),
      tok({ text: "أهلا", speaker: "1", language: "ar", translation_status: "translation" }),
      tok({ text: "مرحبا", speaker: "2", language: "ar", translation_status: "original" }),
      tok({ text: "Hello", speaker: "2", language: "en", translation_status: "translation" }),
    ]);
    expect(rows).toHaveLength(2);
    expect(rows[0]?.origFinal).toBe("Hi");
    expect(rows[1]?.origFinal).toBe("مرحبا");
  });

  it("opens a new row when speaker 1 talks again after speaker 2", () => {
    const rows = rowsFromSonioxTokens([
      tok({ text: "Hello there. ", speaker: "1", language: "en", translation_status: "original" }),
      tok({ text: "Hi everyone. ", speaker: "2", language: "en", translation_status: "original" }),
      tok({ text: "Back to me now.", speaker: "1", language: "en", translation_status: "original" }),
    ]);
    expect(rows).toHaveLength(3);
    expect(rows.map((r) => r.origFinal)).toEqual([
      "Hello there. ",
      "Hi everyone. ",
      "Back to me now.",
    ]);
  });

  it("moves unlabeled lead-in words onto the next speaker instead of the previous bubble", () => {
    const rows = rowsFromSonioxTokens([
      tok({ text: "Hello from one.", speaker: "1", language: "en", translation_status: "original" }),
      tok({ text: "Hi", language: "en", translation_status: "original" }),
      tok({ text: " there from two.", speaker: "2", language: "en", translation_status: "original" }),
    ]);
    expect(rows).toHaveLength(2);
    expect(rows[0]?.origFinal).toBe("Hello from one.");
    expect(rows[1]?.origFinal).toBe("Hi there from two.");
    expect(rows[1]?.speaker).toBe("2");
  });

  it("does not copy a speaker label across a language change", () => {
    const rows = rowsFromSonioxTokens([
      tok({ text: "Hello from one.", speaker: "1", language: "en", translation_status: "original" }),
      tok({ text: "مرحبا", language: "ar", translation_status: "original" }),
      tok({ text: " أهلا", speaker: "2", language: "ar", translation_status: "original" }),
    ]);
    expect(rows.map((row) => row.speaker)).toEqual(["1", "2"]);
    expect(stripeClassesForRows(rows)[0]).not.toBe(stripeClassesForRows(rows)[1]);
  });

  it("opens a new row for a short real speaker turn, not only long ones", () => {
    const rows = rowsFromSonioxTokens([
      tok({ text: "Hello there friend. ", speaker: "1", language: "en", translation_status: "original" }),
      tok({ text: "Hi.", speaker: "2", language: "en", translation_status: "original" }),
      tok({ text: " Welcome back.", speaker: "1", language: "en", translation_status: "original" }),
    ]);
    expect(rows).toHaveLength(3);
    expect(rows.map((r) => r.origFinal)).toEqual([
      "Hello there friend. ",
      "Hi.",
      " Welcome back.",
    ]);
  });

  it("does not open a bubble for a 1-token speaker flicker between the same speaker", () => {
    const rows = rowsFromSonioxTokens([
      tok({ text: "Hello ", speaker: "1", language: "en", translation_status: "original" }),
      tok({ text: "there ", speaker: "1", language: "en", translation_status: "original" }),
      tok({ text: "x", speaker: "2", language: "en", translation_status: "original" }),
      tok({ text: " friend", speaker: "1", language: "en", translation_status: "original" }),
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.origFinal).toBe("Hello there x friend");
  });

  it("still opens a bubble when a new speaker says more than one token", () => {
    const rows = rowsFromSonioxTokens([
      tok({ text: "Hello there friend. ", speaker: "1", language: "en", translation_status: "original" }),
      tok({ text: "Hi", speaker: "2", language: "en", translation_status: "original" }),
      tok({ text: " everyone.", speaker: "2", language: "en", translation_status: "original" }),
    ]);
    expect(rows).toHaveLength(2);
    expect(rows[0]?.origFinal).toBe("Hello there friend. ");
    expect(rows[1]?.origFinal).toBe("Hi everyone.");
  });

  it("keeps one bubble when a short word is finalized again and again", () => {
    const rows = rowsFromSonioxTokens([
      tok({ text: "10.", speaker: "1", language: "en", translation_status: "original" }),
      tok({ text: " عشرة.", speaker: "1", language: "ar", translation_status: "translation" }),
      tok({ text: "10", speaker: "2", language: "en", translation_status: "original" }),
      tok({ text: " عشرة", speaker: "2", language: "ar", translation_status: "translation" }),
      tok({ text: " 10", speaker: "3", language: "en", translation_status: "original" }),
      tok({ text: " عشرة", speaker: "3", language: "ar", translation_status: "translation" }),
      tok({ text: "10", speaker: "1", language: "en", translation_status: "original" }),
      tok({ text: "10", speaker: "1", language: "en", translation_status: "original" }),
      tok({ text: "10", speaker: "4", language: "en", translation_status: "original" }),
      tok({ text: "okay.", speaker: "1", language: "en", translation_status: "original" }),
      tok({ text: "حسنًا.", speaker: "1", language: "ar", translation_status: "translation" }),
      tok({ text: "Okay", speaker: "2", language: "en", translation_status: "original" }),
      tok({ text: "حسنًا.", speaker: "2", language: "ar", translation_status: "translation" }),
    ]);
    expect(rows.map((r) => [r.origFinal, r.transFinal])).toEqual([
      ["10.", " عشرة."],
      ["okay.", "حسنًا."],
    ]);
  });

  it("collapses a short word repeated inside one bubble", () => {
    const rows = rowsFromSonioxTokens([
      tok({ text: "10", speaker: "1", language: "en", translation_status: "original" }),
      tok({ text: " 10", speaker: "1", language: "en", translation_status: "original" }),
      tok({ text: " 10", speaker: "1", language: "en", translation_status: "original" }),
      tok({ text: " 10", speaker: "1", language: "en", translation_status: "original" }),
      tok({ text: " عشرة عشرة عشرة عشرة عشرة عشرة", speaker: "1", language: "ar", translation_status: "translation" }),
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.origFinal).toBe("10");
    expect(rows[0]?.transFinal).toBe(" عشرة");
  });

  it("collapses a yes wall inside the sentence and keeps the real words", () => {
    const rows = rowsFromSonioxTokens([
      tok({
        text: "she cried. Yes. Yes. Yes. Yes. Yes. Yes. Yes. Okay. Yes. Yes. Yes. Yes. Okay. Perfect. Um, just follow up with her doctor.",
        speaker: "1",
        language: "en",
        translation_status: "original",
      }),
      tok({
        text: " بكت. نعم. نعم. نعم. نعم. حسنًا. نعم. نعم. نعم. نعم. حسنًا. فقط تابعي مع الطبيبة.",
        speaker: "1",
        language: "ar",
        translation_status: "translation",
      }),
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.origFinal).toBe(
      "she cried. Yes. Okay. Yes. Okay. Perfect. Just follow up with her doctor.",
    );
    expect(rows[0]?.transFinal).toBe(" بكت. نعم. حسنًا. نعم. حسنًا. فقط تابعي مع الطبيبة.");
  });

  it("collapses All right repeated inside one bubble", () => {
    const rows = rowsFromSonioxTokens([
      tok({
        text: "All right. All right. All right. All right. All right. All right.",
        speaker: "1",
        language: "en",
        translation_status: "original",
      }),
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.origFinal.trim()).toBe("All right.");
  });

  it("collapses a mixed Okay and All right wall in the original column", () => {
    const rows = rowsFromSonioxTokens([
      tok({
        text: "Okay. Okay. All right. All right. All right. All right. Okay. Okay. Okay. Okay.",
        speaker: "1",
        language: "en",
        translation_status: "original",
      }),
      tok({
        text: " حسنًا. حسنًا. حسنًا. حسنًا. حسن. حسن. حسن. حسن.",
        speaker: "1",
        language: "ar",
        translation_status: "translation",
      }),
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.origFinal.trim()).toBe("Okay. Okay. All right. Okay.");
    expect(rows[0]?.transFinal.trim()).toBe("حسنًا.");
  });

  it("collapses a حسنًا and حسن wall that follows a real لا in the translation column", () => {
    const rows = rowsFromSonioxTokens([
      tok({ text: "No. Okay. Ok", speaker: "1", language: "en", translation_status: "original" }),
      tok({
        text: "لا. حسنًا. حسن حسنًا حسن حسنًا حسنًا حسن حسنًا حسنًا حسنًا حسنًا حسن حسنًا حسنًا حسن حسن حسنًا حسن حسنًا حسنًا حسن حسنًا",
        speaker: "1",
        language: "ar",
        translation_status: "translation",
      }),
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.origFinal).toBe("No. Okay. Ok");
    expect(rows[0]?.transFinal.trim()).toBe("لا. حسنًا.");
  });

  it("keeps two real All right lines", () => {
    const rows = rowsFromSonioxTokens([
      tok({ text: "All right.", speaker: "1", language: "en", translation_status: "original" }),
      tok({ text: "<end>", speaker: "1" }),
      tok({ text: " All right.", speaker: "1", language: "en", translation_status: "original" }),
    ]);
    expect(rows.map((row) => row.origFinal.trim()).join(" ")).toBe("All right. All right.");
  });

  it("drops alternating ok and hmm after the first two quiet replies", () => {
    const kept = dropRepeatedAckFinals([
      tok({ text: "Okay.", speaker: "1", language: "en", translation_status: "original" }),
      tok({ text: "حسنًا.", speaker: "1", language: "ar", translation_status: "translation" }),
      tok({ text: "<end>", speaker: "1" }),
      tok({ text: "Hmm.", speaker: "1", language: "en", translation_status: "original" }),
      tok({ text: "همم.", speaker: "1", language: "ar", translation_status: "translation" }),
      tok({ text: "<end>", speaker: "1" }),
      tok({ text: "Okay.", speaker: "1", language: "en", translation_status: "original" }),
      tok({ text: "حسنًا.", speaker: "1", language: "ar", translation_status: "translation" }),
      tok({ text: "<end>", speaker: "1" }),
      tok({ text: "Hmm.", speaker: "1", language: "en", translation_status: "original" }),
      tok({ text: "همم.", speaker: "1", language: "ar", translation_status: "translation" }),
      tok({ text: "<end>", speaker: "1" }),
      tok({ text: "The appointment is tomorrow.", speaker: "1", language: "en", translation_status: "original" }),
    ]);
    expect(kept.map((token) => token.text)).toEqual([
      "Okay.",
      "حسنًا.",
      "<end>",
      "Hmm.",
      "همم.",
      "<end>",
      "The appointment is tomorrow.",
    ]);
  });

  it("drops a stuck All right loop from the token list and keeps the next sentence", () => {
    const tokens: Token[] = [
      tok({ text: "Keep breathing.", speaker: "1", language: "en", translation_status: "original" }),
      tok({ text: " استمر في التنفس.", speaker: "1", language: "ar", translation_status: "translation" }),
      tok({ text: "<end>", speaker: "1" }),
    ];
    for (let i = 0; i < 8; i++) {
      tokens.push(tok({ text: " All right.", speaker: "1", language: "en", translation_status: "original" }));
      tokens.push(tok({ text: " حسنًا.", speaker: "1", language: "ar", translation_status: "translation" }));
      tokens.push(tok({ text: "<end>", speaker: "1" }));
    }
    tokens.push(tok({ text: " Temperature is 97.6.", speaker: "1", language: "en", translation_status: "original" }));
    const kept = dropRepeatedAckFinals(tokens);
    const spoken = rowsFromSonioxTokens(kept).map((row) => row.origFinal).join(" ");
    expect(spoken).toContain("Keep breathing.");
    expect(spoken).toContain("Temperature is 97.6.");
    expect(kept.filter((token) => token.text?.includes("All right")).length).toBe(2);
  });

  it("keeps a short real yes and a real repeated word", () => {
    const rows = rowsFromSonioxTokens([
      tok({
        text: "Yesterday and today, she cried. Yes. Yes. Yes. أنا، أنا، أنا، كما تعلم.",
        speaker: "1",
        language: "ar",
        translation_status: "original",
      }),
    ]);
    expect(rows[0]?.origFinal).toBe("Yesterday and today, she cried. Yes. Yes. Yes. أنا، أنا، أنا، كما تعلم.");
  });

  it("shows the same short word again after real speech", () => {
    const rows = rowsFromSonioxTokens([
      tok({ text: "10.", speaker: "1", language: "en", translation_status: "original" }),
      tok({ text: "10", speaker: "2", language: "en", translation_status: "original" }),
      tok({ text: "عطتني الإيصال.", speaker: "1", language: "ar", translation_status: "original" }),
      tok({ text: "She gave me the receipt.", speaker: "1", language: "en", translation_status: "translation" }),
      tok({ text: "10", speaker: "2", language: "en", translation_status: "original" }),
    ]);
    expect(rows.map((r) => r.origFinal)).toEqual(["10.", "عطتني الإيصال.", "10"]);
  });

  it("keeps a real number that looks like two copies", () => {
    const rows = rowsFromSonioxTokens([
      tok({ text: "1010", speaker: "1", language: "en", translation_status: "original" }),
      tok({ text: "111", speaker: "1", language: "en", translation_status: "original" }),
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.origFinal).toBe("1010111");
  });

  it("does not open a new bubble when only the translation speaker id differs", () => {
    const rows = rowsFromSonioxTokens([
      tok({ text: "Hello", speaker: "1", language: "en", translation_status: "original" }),
      tok({ text: "مرحبا", speaker: "2", language: "ar", translation_status: "translation" }),
      tok({ text: " again", speaker: "1", language: "en", translation_status: "original" }),
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.origFinal).toBe("Hello again");
    expect(rows[0]?.transFinal).toBe("مرحبا");
  });
});

describe("snapshotLinesFromSonioxXRows", () => {
  it("keeps original and translation lines aligned", () => {
    expect(
      snapshotLinesFromSonioxXRows([
        {
          id: "sx-1",
          origFinal: "Hello",
          origPartial: " there",
          transFinal: "مرحبا",
          transPartial: "",
        },
      ]),
    ).toEqual({
      transcriptLines: ["Hello there"],
      translationLines: ["مرحبا"],
    });
  });

  it("does not snapshot dialect sexual Arabic as eat", () => {
    expect(
      snapshotLinesFromSonioxXRows([
        {
          id: "sx-1",
          origFinal: "بس هي كانت عايزة تتناك.",
          origPartial: "",
          transFinal: "but she wanted to eat.",
          transPartial: "",
        },
      ]).translationLines,
    ).toEqual(["but she wanted to get fucked."]);
  });
});

describe("attachNonFinalRows", () => {
  it("keeps committed rows stable and paints the live tail on the last bubble", () => {
    const finalized = rowsFromSonioxTokens([
      tok({ text: "Hello ", speaker: "1", language: "en", translation_status: "original" }),
      tok({ text: "مرحبا ", speaker: "1", language: "ar", translation_status: "translation" }),
    ]);
    const live = attachNonFinalRows(finalized, [
      tok({ text: "world", speaker: "1", language: "en", translation_status: "original", is_final: false }),
    ]);
    expect(live).toHaveLength(1);
    expect(live[0]?.origFinal).toBe("Hello ");
    expect(live[0]?.origPartial).toBe("world");
    expect(live[0]).not.toBe(finalized[0]);
  });

  it("opens a live bubble when the live words switch to the other language", () => {
    const finalized = rowsFromSonioxTokens([
      tok({ text: "How much was there?", speaker: "1", language: "en", translation_status: "original" }),
    ]);
    const live = attachNonFinalRows(finalized, [
      tok({ text: "عشرة آلاف", speaker: "1", language: "ar", translation_status: "original", is_final: false }),
    ]);
    expect(live).toHaveLength(2);
    expect(live[0]?.origPartial).toBe("");
    expect(live[1]).toMatchObject({ id: "live-1", origPartial: "عشرة آلاف" });
    const grown = attachNonFinalRows(finalized, [
      tok({ text: "عشرة آلاف جنيه", speaker: "1", language: "ar", translation_status: "original", is_final: false }),
    ]);
    expect(grown[1]).toMatchObject({ id: "live-1", origPartial: "عشرة آلاف جنيه" });
  });

  it("keeps a live word on the current line when Soniox briefly retags the speaker", () => {
    const finalized = rowsFromSonioxTokens([
      tok({ text: "Okay. Are you traveling", speaker: "1", language: "en", translation_status: "original" }),
    ]);
    const frames = [
      [tok({ text: " with", speaker: "1", language: "en", translation_status: "original", is_final: false })],
      [tok({ text: " with", speaker: "2", language: "en", translation_status: "original", is_final: false })],
      [tok({ text: "w", speaker: "2", language: "ar", translation_status: "original", is_final: false })],
      [tok({ text: " with any", speaker: "1", language: "en", translation_status: "original", is_final: false })],
    ];
    for (const partials of frames) {
      const live = attachNonFinalRows(finalized, partials);
      expect(live).toHaveLength(1);
      expect(live[0]?.id).toBe("sx-1");
      expect(live[0]?.origPartial).toBe(partials[0]!.text);
    }
  });

  it("still opens the other speaker's bubble once those words are final", () => {
    const rows = rowsFromSonioxTokens([
      tok({ text: "How much was there?", speaker: "1", language: "en", translation_status: "original" }),
      tok({ text: "عشرة آلاف", speaker: "2", language: "ar", translation_status: "original" }),
    ]);
    expect(rows).toHaveLength(2);
    expect(rows[0]?.origFinal).toBe("How much was there?");
    expect(rows[1]?.origFinal).toBe("عشرة آلاف");
    expect(rows[1]?.speaker).toBe("2");
  });

  it("does not open a live bubble for another copy of the same short word", () => {
    const finalized = rowsFromSonioxTokens([
      tok({ text: "10", speaker: "1", language: "en", translation_status: "original" }),
      tok({ text: " عشرة", speaker: "1", language: "ar", translation_status: "translation" }),
    ]);
    const live = attachNonFinalRows(finalized, [
      tok({ text: "10", speaker: "2", language: "en", translation_status: "original", is_final: false }),
    ]);
    expect(live[0]?.origFinal).toBe("10");
    expect(live[0]?.transFinal).toBe(" عشرة");
    expect(live.some((row) => `${row.origFinal}${row.origPartial}`.includes("10"))).toBe(true);
    expect(new Set(live.map((row) => row.id)).size).toBe(live.length);
  });

  it("paints a live translation on its own final original, then continues the live row", () => {
    const finalized = rowsFromSonioxTokens([
      tok({ text: "How much?", speaker: "1", language: "en", translation_status: "original" }),
      tok({ text: " عشرة", speaker: "1", language: "ar", translation_status: "original" }),
    ]);
    const live = attachNonFinalRows(finalized, [
      tok({ text: "كم؟", speaker: "1", language: "ar", translation_status: "translation", is_final: false }),
      tok({ text: " آلاف", speaker: "1", language: "ar", translation_status: "original", is_final: false }),
    ]);
    expect(live).toHaveLength(2);
    expect(live[0]).toMatchObject({ origFinal: "How much?", transPartial: "كم؟" });
    expect(live[1]).toMatchObject({ origFinal: " عشرة", origPartial: " آلاف" });
  });
});

describe("stripeClassesForRows", () => {
  it("gives each language its own stripe when Soniox keeps one speaker id", () => {
    const rows = rowsFromSonioxTokens([
      tok({ text: "Hello", speaker: "1", language: "en", translation_status: "original" }),
      tok({ text: "Hola", speaker: "1", language: "es", translation_status: "translation" }),
      tok({ text: "<end>", speaker: "1" }),
      tok({ text: "Buenos días", speaker: "1", language: "es", translation_status: "original" }),
      tok({ text: "Good morning", speaker: "1", language: "en", translation_status: "translation" }),
    ]);
    expect(rows.map((row) => row.origLang)).toEqual(["en", "es"]);
    const stripes = stripeClassesForRows(rows);
    expect(stripes[0]).not.toBe(stripes[1]);
    expect(stripeSlotKey("1", "en")).toBe("1:en");
    expect(stripeSlotKey("1", "es")).toBe("1:es");
  });

  it("keeps two speakers of the same language on different stripes", () => {
    const rows = [
      {
        id: "a",
        speaker: "1",
        origLang: "en",
        origFinal: "Hello",
        origPartial: "",
        transFinal: "",
        transPartial: "",
      },
      {
        id: "b",
        speaker: "2",
        origLang: "en",
        origFinal: "Hi",
        origPartial: "",
        transFinal: "",
        transPartial: "",
      },
    ];
    const stripes = stripeClassesForRows(rows);
    expect(stripes[0]).not.toBe(stripes[1]);
  });

  it("keeps the same stripe for the same speaker across long-pause rows", () => {
    const rows = rowsFromSonioxTokens([
      tok({
        text: "One",
        speaker: "1",
        language: "en",
        translation_status: "original",
        start_ms: 0,
        end_ms: 800,
      }),
      tok({ text: "<end>", speaker: "1" }),
      tok({
        text: "Two",
        speaker: "1",
        language: "en",
        translation_status: "original",
        start_ms: 20_000,
        end_ms: 21_000,
      }),
    ]);
    expect(rows).toHaveLength(2);
    const stripes = stripeClassesForRows(rows);
    expect(stripes[0]).toBe(stripes[1]);
  });

  it("uses distinct slots for different speakers", () => {
    const rows = [
      {
        id: "a",
        speaker: "1",
        origLang: "en",
        origFinal: "Hello",
        origPartial: "",
        transFinal: "",
        transPartial: "",
      },
      {
        id: "b",
        speaker: "2",
        origLang: "ar",
        origFinal: "مرحبا",
        origPartial: "",
        transFinal: "",
        transPartial: "",
      },
    ];
    const stripes = stripeClassesForRows(rows);
    expect(stripes[0]).toBe(ROW_STRIPE_COLOR_CLASSES[0]);
    expect(stripes[1]).toBe(ROW_STRIPE_COLOR_CLASSES[1]);
  });
});

import { describe, expect, it } from "vitest";
import type { Token } from "@soniox/speech-to-text-web";
import { attachNonFinalRows, dropRepeatedAckFinals, rowsFromSonioxTokens, snapshotLinesFromSonioxXRows, ROW_STRIPE_COLOR_CLASSES, stabilizeLiveTokens, stripeClassesForRows, stripeSlotKey } from "./rows-from-tokens";

function tok(partial: Partial<Token> & Pick<Token, "text"> & { source_language?: string }): Token {
  return {
    confidence: 1,
    is_final: true,
    ...partial,
  };
}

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

  it("splits an English turn and an Arabic reply that share one speaker id (phone call case)", () => {
    const rows = rowsFromSonioxTokens([
      tok({ text: "Uh, possibly 10.", speaker: "1", language: "en", translation_status: "original" }),
      tok({ text: " Ten what?", speaker: "1", language: "en", translation_status: "original" }),
      tok({ text: "آه، ربما 10. عشرة ماذا؟", speaker: "1", language: "ar", translation_status: "translation" }),
      tok({ text: " آلاف عطتني.", speaker: "1", language: "ar", translation_status: "original" }),
      tok({ text: "She gave me thousands.", speaker: "1", language: "en", translation_status: "translation" }),
      tok({ text: " Okay.", speaker: "1", language: "en", translation_status: "original" }),
      tok({ text: " حسنًا.", speaker: "1", language: "ar", translation_status: "translation" }),
    ]);
    expect(rows.map((r) => [r.origLang, r.origFinal, r.transFinal])).toEqual([
      ["en", "Uh, possibly 10. Ten what?", "آه، ربما 10. عشرة ماذا؟"],
      ["ar", " آلاف عطتني.", "She gave me thousands."],
      ["en", " Okay.", " حسنًا."],
    ]);
  });

  it("keeps a late translation on the earlier line when the next line is the same language", () => {
    const rows = rowsFromSonioxTokens([
      tok({
        text: "بقع زرقاء وتشققات في الجلد.",
        speaker: "1",
        language: "ar",
        translation_status: "original",
        start_ms: 1000,
        end_ms: 4000,
      }),
      tok({
        text: "آخر.",
        speaker: "1",
        language: "ar",
        translation_status: "original",
        start_ms: 15000,
        end_ms: 15400,
      }),
      tok({
        text: "blue spots appearing and cracks in the skin.",
        speaker: "1",
        language: "en",
        translation_status: "translation",
        source_language: "ar",
      }),
    ]);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      origFinal: "بقع زرقاء وتشققات في الجلد.",
      transFinal: "blue spots appearing and cracks in the skin.",
    });
    expect(rows[1]).toMatchObject({ origFinal: "آخر.", transFinal: "" });
  });

  it("keeps a late translation on the earlier English line when Okay opens next", () => {
    const rows = rowsFromSonioxTokens([
      tok({
        text: "Don't. That's not the number. Don't.",
        speaker: "1",
        language: "en",
        translation_status: "original",
        start_ms: 1000,
        end_ms: 3000,
      }),
      tok({
        text: "Okay.",
        speaker: "1",
        language: "en",
        translation_status: "original",
        start_ms: 14000,
        end_ms: 14500,
      }),
      tok({
        text: "لا. هذا ليس الرقم. لا.",
        speaker: "1",
        language: "ar",
        translation_status: "translation",
        source_language: "en",
      }),
    ]);
    expect(rows).toHaveLength(2);
    expect(rows[0]?.transFinal).toBe("لا. هذا ليس الرقم. لا.");
    expect(rows[1]).toMatchObject({ origFinal: "Okay.", transFinal: "" });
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
    expect(rows.map((r) => [r.origFinal, r.transFinal])).toEqual([
      ["أنا هترجم كل حاجة. ", "I will translate everything. "],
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

  it("opens a bubble for an English word inside Arabic too (every language change)", () => {
    const rows = rowsFromSonioxTokens([
      tok({ text: "ابعتيلي على ", speaker: "1", language: "ar", translation_status: "original" }),
      tok({ text: "WhatsApp", speaker: "1", language: "en", translation_status: "original" }),
      tok({ text: " دلوقتي.", speaker: "1", language: "ar", translation_status: "original" }),
      tok({ text: "Send it to me on WhatsApp now.", speaker: "1", language: "en", translation_status: "translation" }),
    ]);
    expect(rows.map((r) => r.origFinal)).toEqual(["ابعتيلي على ", "WhatsApp", " دلوقتي."]);
    expect(rows[2]?.transFinal).toBe("Send it to me on WhatsApp now.");
  });

  it("applies the same language split to every pair (EN↔ES)", () => {
    const rows = rowsFromSonioxTokens([
      tok({ text: "Mándamelo por ", speaker: "1", language: "es", translation_status: "original" }),
      tok({ text: "Send it to me by ", speaker: "1", language: "en", translation_status: "translation" }),
      tok({ text: "I need the email now.", speaker: "1", language: "en", translation_status: "original" }),
      tok({ text: "Necesito el correo ahora.", speaker: "1", language: "es", translation_status: "translation" }),
    ]);
    expect(rows.map((r) => [r.origLang, r.transFinal])).toEqual([
      ["es", "Send it to me by "],
      ["en", "Necesito el correo ahora."],
    ]);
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

  it("collapses a stuck No and لا loop and keeps a later real No", () => {
    const rows = rowsFromSonioxTokens([
      tok({ text: "Yes or no?", speaker: "1", language: "en", translation_status: "original" }),
      tok({ text: "نعم أم لا؟", speaker: "1", language: "ar", translation_status: "translation" }),
      tok({ text: "No.", speaker: "2", language: "en", translation_status: "original" }),
      tok({ text: "لا.", speaker: "2", language: "ar", translation_status: "translation" }),
      tok({ text: "لا.", speaker: "2", language: "ar", translation_status: "original" }),
      tok({ text: "No.", speaker: "2", language: "en", translation_status: "translation" }),
      tok({ text: "لا. لا. لا.", speaker: "3", language: "ar", translation_status: "original" }),
      tok({ text: "No. No. No.", speaker: "3", language: "en", translation_status: "translation" }),
      tok({ text: "The vaccine is tomorrow.", speaker: "1", language: "en", translation_status: "original" }),
      tok({ text: "اللقاح غدًا.", speaker: "1", language: "ar", translation_status: "translation" }),
      tok({ text: "No.", speaker: "2", language: "en", translation_status: "original" }),
      tok({ text: "لا.", speaker: "2", language: "ar", translation_status: "translation" }),
    ]);
    expect(rows.map((r) => r.origFinal)).toEqual([
      "Yes or no?",
      "No.",
      "The vaccine is tomorrow.",
      "No.",
    ]);
  });

  it("collapses a stuck All right wall and keeps the next real sentence", () => {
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
    expect(spoken.match(/All right/g)?.length ?? 0).toBeLessThanOrEqual(2);
    expect(kept.filter((token) => token.text?.includes("All right")).length).toBe(2);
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

  it("keeps two real All right lines", () => {
    const rows = rowsFromSonioxTokens([
      tok({ text: "All right.", speaker: "1", language: "en", translation_status: "original" }),
      tok({ text: "<end>", speaker: "1" }),
      tok({ text: " All right.", speaker: "1", language: "en", translation_status: "original" }),
    ]);
    expect(rows.map((row) => row.origFinal.trim()).join(" ")).toBe("All right. All right.");
  });

  it("stops a stuck acknowledgement loop from growing the token list", () => {
    const tokens = dropRepeatedAckFinals([
      tok({ text: "No.", speaker: "1", language: "en", translation_status: "original" }),
      tok({ text: "لا.", speaker: "1", language: "ar", translation_status: "translation" }),
      tok({ text: "لا.", speaker: "2", language: "ar", translation_status: "original" }),
      tok({ text: "No.", speaker: "2", language: "en", translation_status: "translation" }),
      tok({ text: "لا.", speaker: "3", language: "ar", translation_status: "original" }),
      tok({ text: "No.", speaker: "3", language: "en", translation_status: "translation" }),
      tok({ text: "No.", speaker: "1", language: "en", translation_status: "original" }),
      tok({ text: "لا.", speaker: "1", language: "ar", translation_status: "translation" }),
    ]);
    expect(tokens.map((token) => token.text)).toEqual(["No.", "لا.", "لا.", "No."]);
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
      "she cried. Yes. Okay. Yes. Okay. Perfect. Um, just follow up with her doctor.",
    );
    expect(rows[0]?.transFinal).toBe(" بكت. نعم. حسنًا. نعم. حسنًا. فقط تابعي مع الطبيبة.");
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

  it("stops a mixed حسنًا translation wall and keeps the real sentence", () => {
    const wall =
      "حسنًا. لهذه بعض أدوية الصباح لأعطيها إياها الآن. حسنًا. حسنًا حسنًا حسنًا حسن حسنًا حسنًا حسن حسنًا حسنًا حسنًا حسنًا";
    const rows = rowsFromSonioxTokens([
      tok({
        text: "Okay. I have some morning meds to give her right now. Okay.",
        speaker: "1",
        language: "en",
        translation_status: "original",
      }),
      tok({ text: wall, speaker: "1", language: "ar", translation_status: "translation" }),
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.origFinal).toBe("Okay. I have some morning meds to give her right now. Okay.");
    expect(rows[0]?.transFinal).toBe("حسنًا. لهذه بعض أدوية الصباح لأعطيها إياها الآن. حسنًا.");
  });

  it("drops later translation-only Okay copies and keeps the next real line", () => {
    const tokens: Token[] = [
      tok({
        text: "Okay. I have some morning meds to give her right now.",
        speaker: "1",
        language: "en",
        translation_status: "original",
      }),
      tok({
        text: "حسنًا. لهذه بعض أدوية الصباح لأعطيها إياها الآن.",
        speaker: "1",
        language: "ar",
        translation_status: "translation",
      }),
      tok({ text: "<end>", speaker: "1" }),
    ];
    for (let i = 0; i < 8; i++) {
      tokens.push(tok({ text: i % 2 === 0 ? " حسنًا" : " حسن", speaker: "1", language: "ar", translation_status: "translation" }));
      tokens.push(tok({ text: "<end>", speaker: "1" }));
    }
    tokens.push(tok({ text: " The dose is ready.", speaker: "1", language: "en", translation_status: "original" }));
    tokens.push(tok({ text: " الجرعة جاهزة.", speaker: "1", language: "ar", translation_status: "translation" }));
    const kept = dropRepeatedAckFinals(tokens);
    const rows = rowsFromSonioxTokens(kept);
    const spoken = rows.map((row) => row.origFinal).join(" ");
    const translated = rows.map((row) => row.transFinal).join(" ");
    expect(spoken).toContain("morning meds");
    expect(spoken).toContain("The dose is ready.");
    expect(translated).toContain("الجرعة جاهزة.");
    expect(translated.match(/حسنًا|حسن/g)?.length ?? 0).toBeLessThanOrEqual(3);
  });

  it("collapses a glued حسنًا tail after a real translation", () => {
    const rows = rowsFromSonioxTokens([
      tok({ text: "Okay. I have some morning meds.", speaker: "1", language: "en", translation_status: "original" }),
      tok({
        text: `حسنًا. لهذه بعض أدوية الصباح. ${"حسنًا".repeat(12)}`,
        speaker: "1",
        language: "ar",
        translation_status: "translation",
      }),
    ]);
    expect(rows[0]?.transFinal).toBe("حسنًا. لهذه بعض أدوية الصباح. حسنًا");
  });

  it("drops a repeated Okay translation even when it arrives after the spoken copy", () => {
    const stream: Token[] = [
      tok({ text: "Keep breathing.", speaker: "1", language: "en", translation_status: "original" }),
      tok({ text: "استمر في التنفس.", speaker: "1", language: "ar", translation_status: "translation" }),
      tok({ text: "<end>", speaker: "1" }),
    ];
    for (let i = 0; i < 6; i++) {
      stream.push(tok({ text: " Okay.", speaker: "1", language: "en", translation_status: "original" }));
      stream.push(tok({ text: i % 2 ? " حسن" : " حسنًا.", speaker: "1", language: "ar", translation_status: "translation" }));
      stream.push(tok({ text: "<end>", speaker: "1" }));
    }
    stream.push(tok({ text: " Temperature is 97.6.", speaker: "1", language: "en", translation_status: "original" }));
    stream.push(tok({ text: " الحرارة 97.6.", speaker: "1", language: "ar", translation_status: "translation" }));
    let kept: Token[] = [];
    for (const token of stream) kept = dropRepeatedAckFinals(kept.concat([token]));
    const rows = rowsFromSonioxTokens(kept);
    const spoken = rows.map((row) => row.origFinal).join(" ");
    const translated = rows.map((row) => row.transFinal).join(" ");
    expect(spoken).toContain("Keep breathing.");
    expect(spoken).toContain("Temperature is 97.6.");
    expect(spoken.match(/Okay/g)?.length ?? 0).toBeLessThanOrEqual(2);
    expect(translated.match(/حسنًا|حسن/g)?.length ?? 0).toBeLessThanOrEqual(2);
  });

  it("keeps two real حسنًا translations and one spoken حسن", () => {
    const rows = rowsFromSonioxTokens([
      tok({ text: "Okay.", speaker: "1", language: "en", translation_status: "original" }),
      tok({ text: "حسنًا.", speaker: "1", language: "ar", translation_status: "translation" }),
      tok({ text: "<end>", speaker: "1" }),
      tok({ text: " Okay.", speaker: "1", language: "en", translation_status: "original" }),
      tok({ text: " حسنًا.", speaker: "1", language: "ar", translation_status: "translation" }),
      tok({ text: "حسن", speaker: "2", language: "ar", translation_status: "original" }),
      tok({ text: "Hassan", speaker: "2", language: "en", translation_status: "translation" }),
    ]);
    expect(rows.map((row) => row.origFinal.trim()).join(" ")).toContain("حسن");
    expect(rows.map((row) => row.transFinal.trim()).join(" ")).toContain("حسنًا. حسنًا.");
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

  it("opens a live bubble when the live words are in the other language", () => {
    const finalized = rowsFromSonioxTokens([
      tok({ text: "How much was there?", speaker: "1", language: "en", translation_status: "original" }),
    ]);
    const live = attachNonFinalRows(finalized, [
      tok({ text: "عشرة آلاف", speaker: "1", language: "ar", translation_status: "original", is_final: false }),
    ]);
    expect(live).toHaveLength(2);
    expect(live[1]?.origPartial).toBe("عشرة آلاف");
    expect(live[0]?.id).toBe("sx-1");
    expect(live[1]?.id).toBe("live-1");
    const grown = attachNonFinalRows(finalized, [
      tok({ text: "عشرة آلاف جنيه", speaker: "1", language: "ar", translation_status: "original", is_final: false }),
    ]);
    expect(grown[1]?.id).toBe("live-1");
    expect(grown[1]?.origPartial).toBe("عشرة آلاف جنيه");
  });

  it("does not open a live bubble for another لا after a final No", () => {
    const finalized = rowsFromSonioxTokens([
      tok({ text: "No.", speaker: "2", language: "en", translation_status: "original" }),
      tok({ text: "لا.", speaker: "2", language: "ar", translation_status: "translation" }),
    ]);
    const live = attachNonFinalRows(finalized, [
      tok({ text: "لا.", speaker: "3", language: "ar", translation_status: "original", is_final: false }),
      tok({ text: "No.", speaker: "3", language: "en", translation_status: "translation", is_final: false }),
    ]);
    expect(live[0]?.origFinal).toBe("No.");
    expect(live.some((row) => `${row.origFinal}${row.origPartial}`.includes("لا"))).toBe(true);
    expect(new Set(live.map((row) => row.id)).size).toBe(live.length);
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
    expect(live.some((row) => `${row.origFinal}${row.origPartial}`.includes("10"))).toBe(true);
    expect(live.map((row) => `${row.origFinal}${row.origPartial}`).join("")).toContain("10");
    expect(new Set(live.map((row) => row.id)).size).toBe(live.length);
  });

  it("still writes the next sentence after a stuck Yes partial", () => {
    const finalized = rowsFromSonioxTokens([
      tok({ text: "I didn't catch you.", speaker: "1", language: "en", translation_status: "original" }),
      tok({ text: "Yes.", speaker: "2", language: "en", translation_status: "original" }),
    ]);
    const stuck = attachNonFinalRows(finalized, [
      tok({ text: "Yes.", language: "en", translation_status: "original", is_final: false }),
    ]);
    expect(stuck.some((row) => `${row.origFinal}${row.origPartial}`.includes("Yes."))).toBe(true);
    const next = attachNonFinalRows(finalized, [
      tok({ text: "Can you repeat the date?", speaker: "1", language: "en", translation_status: "original", is_final: false }),
    ]);
    expect(next.map((row) => `${row.origFinal}${row.origPartial}`).join(" ")).toContain("Can you repeat the date?");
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
  it("keeps the same stripe when the same speaker code-switches language", () => {
    const rows = rowsFromSonioxTokens([
      tok({ text: "Hello", speaker: "1", language: "en", translation_status: "original" }),
      tok({ text: "Hola", speaker: "1", language: "es", translation_status: "translation" }),
      tok({ text: "<end>", speaker: "1" }),
      tok({ text: "Buenos días", speaker: "1", language: "es", translation_status: "original" }),
      tok({ text: "Good morning", speaker: "1", language: "en", translation_status: "translation" }),
    ]);
    expect(rows.map((r) => r.origLang)).toEqual(["en", "es"]);
    const stripes = stripeClassesForRows(rows);
    expect(stripes[0]).toBe(stripes[1]);
    expect(stripeSlotKey("1", "en")).toBe("1");
    expect(stripeSlotKey("1", "es")).toBe("1");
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

  it("gives two English speakers different stripe colors", () => {
    const rows = rowsFromSonioxTokens([
      tok({ text: "Can you come tomorrow?", speaker: "1", language: "en", translation_status: "original" }),
      tok({ text: "Yes, I can.", speaker: "2", language: "en", translation_status: "original" }),
      tok({ text: "Thank you.", speaker: "1", language: "en", translation_status: "original" }),
    ]);
    expect(rows.map((r) => r.speaker)).toEqual(["1", "2", "1"]);
    const stripes = stripeClassesForRows(rows);
    expect(stripes[0]).toBe(stripes[2]);
    expect(stripes[0]).not.toBe(stripes[1]);
  });

  it("keeps an unlabeled same-language reply on the current speaker color", () => {
    const rows = rowsFromSonioxTokens([
      tok({ text: "Have you had any pain?", speaker: "1", language: "en", translation_status: "original" }),
      tok({ text: "No.", language: "en", translation_status: "original" }),
      tok({ text: "Okay, and do you feel safe?", speaker: "1", language: "en", translation_status: "original" }),
    ]);
    expect(rows.every((row) => row.speaker === "1")).toBe(true);
    const stripes = stripeClassesForRows(rows);
    expect(new Set(stripes).size).toBe(1);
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

  it("gives every labeled speaker a color and keeps that color when they talk again", () => {
    const rows = rowsFromSonioxTokens([
      tok({ text: "First.", speaker: "1", language: "en", translation_status: "original" }),
      tok({ text: "Second.", speaker: "2", language: "en", translation_status: "original" }),
      tok({ text: "Third.", speaker: "3", language: "en", translation_status: "original" }),
      tok({ text: "Back to first.", speaker: "1", language: "en", translation_status: "original" }),
      tok({ text: "Back to second.", speaker: "2", language: "en", translation_status: "original" }),
    ]);
    expect(rows.map((r) => r.speaker)).toEqual(["1", "2", "3", "1", "2"]);
    const stripes = stripeClassesForRows(rows);
    expect(new Set(stripes.slice(0, 3)).size).toBe(3);
    expect(stripes[0]).toBe(stripes[3]);
    expect(stripes[1]).toBe(stripes[4]);
    expect(stripes[0]).not.toBe(stripes[1]);
    expect(stripes[1]).not.toBe(stripes[2]);
  });

  it("treats speaker 1 and speaker \"1\" as the same person", () => {
    expect(stripeSlotKey("1")).toBe(stripeSlotKey(" 1 "));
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
        speaker: " 1 ",
        origLang: "en",
        origFinal: "Again",
        origPartial: "",
        transFinal: "",
        transPartial: "",
      },
    ];
    const stripes = stripeClassesForRows(rows);
    expect(stripes[0]).toBe(stripes[1]);
  });
});

describe("live tag flicker", () => {
  it("keeps a live continuation on the same line when the language tag flips", () => {
    const finals = [
      tok({ text: "Hello", speaker: "1", language: "en", translation_status: "original" }),
    ];
    const finalized = rowsFromSonioxTokens(finals);
    const english = attachNonFinalRows(finalized, [
      tok({ text: " there", speaker: "1", language: "en", translation_status: "original", is_final: false }),
    ]);
    const flipped = attachNonFinalRows(finalized, [
      tok({ text: " there", speaker: "1", language: "ar", translation_status: "original", is_final: false }),
    ]);
    expect(english).toHaveLength(1);
    expect(flipped).toHaveLength(1);
    expect(`${flipped[0]?.origFinal}${flipped[0]?.origPartial}`).toBe("Hello there");
    expect(stripeClassesForRows(english)[0]).toBe(stripeClassesForRows(flipped)[0]);
  });

  it("keeps a split live word together when the last letters change language", () => {
    const finalized = rowsFromSonioxTokens([
      tok({ text: "Hello", speaker: "1", language: "en", translation_status: "original" }),
    ]);
    const live = attachNonFinalRows(finalized, [
      tok({ text: " th", speaker: "1", language: "en", translation_status: "original", is_final: false }),
      tok({ text: "ere", speaker: "1", language: "ar", translation_status: "original", is_final: false }),
    ]);
    expect(live).toHaveLength(1);
    expect(`${live[0]?.origFinal}${live[0]?.origPartial}`).toBe("Hello there");
  });

  it("keeps the earlier live speaker when the same unfinished words change speaker", () => {
    const previous = [
      tok({ text: " there", speaker: "1", language: "en", translation_status: "original", is_final: false }),
    ];
    const next = [
      tok({ text: " there", speaker: "2", language: "en", translation_status: "original", is_final: false }),
    ];
    const stable = stabilizeLiveTokens(previous, next);
    expect(stable[0]?.speaker).toBe("1");
    const finalized = rowsFromSonioxTokens([
      tok({ text: "Hello", speaker: "1", language: "en", translation_status: "original" }),
    ]);
    const live = attachNonFinalRows(finalized, stable);
    expect(live).toHaveLength(1);
    expect(live[0]?.speaker).toBe("1");
    expect(`${live[0]?.origFinal}${live[0]?.origPartial}`).toBe("Hello there");
  });

  it("still opens a live line when the other language actually starts", () => {
    const finalized = rowsFromSonioxTokens([
      tok({ text: "How much was there?", speaker: "1", language: "en", translation_status: "original" }),
    ]);
    const live = attachNonFinalRows(finalized, [
      tok({ text: "عشرة آلاف", speaker: "1", language: "ar", translation_status: "original", is_final: false }),
    ]);
    expect(live).toHaveLength(2);
    expect(live[1]?.origPartial).toBe("عشرة آلاف");
  });

  it("keeps English and Arabic parties on fixed colors for the whole call", () => {
    const rows = rowsFromSonioxTokens([
      tok({ text: "Like what? Sorry.", speaker: "1", language: "en", translation_status: "original" }),
      tok({ text: "إيه؟", speaker: "2", language: "ar", translation_status: "original" }),
      tok({ text: "I did not catch you.", speaker: "1", language: "en", translation_status: "original" }),
      tok({ text: "نعم.", speaker: "2", language: "ar", translation_status: "original" }),
    ]);
    const stripes = stripeClassesForRows(rows);
    expect(stripes[0]).toBe(stripes[2]);
    expect(stripes[1]).toBe(stripes[3]);
    expect(stripes[0]).not.toBe(stripes[1]);
  });

  it("does not paint an unlabeled Arabic turn with the English speaker color", () => {
    const finalized = rowsFromSonioxTokens([
      tok({ text: "Like what? Sorry.", speaker: "1", language: "en", translation_status: "original" }),
    ]);
    const live = attachNonFinalRows(finalized, [
      tok({ text: "هل تسمعني؟", language: "ar", translation_status: "original", is_final: false }),
    ]);
    expect(live).toHaveLength(2);
    expect(live[1]?.speaker).not.toBe("1");
    const stripes = stripeClassesForRows(live);
    expect(stripes[0]).not.toBe(stripes[1]);
  });

  it("keeps a live unlabeled continuation on the current speaker color", () => {
    const finalized = rowsFromSonioxTokens([
      tok({ text: "Hello", speaker: "1", language: "en", translation_status: "original" }),
    ]);
    const live = attachNonFinalRows(finalized, [
      tok({ text: " there", language: "en", translation_status: "original", is_final: false }),
    ]);
    expect(live).toHaveLength(1);
    expect(live[0]?.speaker).toBe("1");
    expect(stripeClassesForRows(live)[0]).toBe(stripeClassesForRows(finalized)[0]);
  });
});

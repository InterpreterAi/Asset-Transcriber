import { describe, expect, it } from "vitest";
import { buildStableDialectContext } from "./stable-dialect-context";
import {
  englishPivotPairKey,
  mergeSonioxXInterpreterContext,
  packTermsForPair,
  userGlossaryToTerms,
  SONIOX_X_CONTEXT_SAFE_CHARS,
  SONIOX_X_JA_CONTEXT_SAFE_CHARS,
} from "./interpreter-glossary";

describe("interpreter glossary", () => {
  it("uses English as the pivot pair key", () => {
    expect(englishPivotPairKey("ar", "en")).toBe("en-ar");
    expect(englishPivotPairKey("en", "nl")).toBe("en-nl");
    expect(englishPivotPairKey("fr", "de")).toBeNull();
  });

  it("turns user glossary rows into both translation directions", () => {
    const terms = userGlossaryToTerms(
      [{ term: "MRI", translation: "الرنين المغناطيسي", sourceLanguage: "en", targetLanguage: "ar" }],
      "en",
      "ar",
    );
    expect(terms).toEqual([
      { source: "MRI", target: "الرنين المغناطيسي" },
      { source: "الرنين المغناطيسي", target: "MRI" },
    ]);
  });

  it("keeps merged context under the Soniox 10k-char budget", () => {
    const dialect = buildStableDialectContext("en", "ar");
    const pack = packTermsForPair("en", "ar");
    const ctx = mergeSonioxXInterpreterContext({
      dialect,
      packTerms: pack.translationTerms,
      packPins: pack.recognitionPins,
      packLines: pack.glossaryLines,
      userTerms: [{ source: "MRI", target: "الرنين المغناطيسي" }],
      langA: "en",
      langB: "ar",
    });
    expect(JSON.stringify(ctx).length).toBeLessThanOrEqual(SONIOX_X_CONTEXT_SAFE_CHARS);
    expect(ctx.translation_terms?.some((t) => t.source === "MRI")).toBe(true);
    expect(ctx.translation_terms?.some((t) => t.target === "MRI")).toBe(true);
    expect(ctx.terms).toBeUndefined();
    expect(ctx.general?.some((kv) => kv.key === "call_opening")).toBe(false);
    expect(JSON.stringify(ctx.general)).not.toMatch(/thank you for calling/i);
    expect(ctx.general?.find((kv) => kv.key === "domain")?.value).toMatch(/Telephone and video interpreting/i);
    expect(ctx.general?.find((kv) => kv.key === "domain")?.value).not.toMatch(/^Healthcare interpretation$/i);
  });

  it("loads the en-ar medical pack both directions", () => {
    const pack = packTermsForPair("en", "ar");
    expect(pack.translationTerms.some((t) => t.source === "CPR" && t.target === "الإنعاش القلبي الرئوي")).toBe(
      true,
    );
    expect(pack.translationTerms.some((t) => t.source === "الإنعاش القلبي الرئوي" && t.target === "CPR")).toBe(
      true,
    );
    expect(pack.glossaryLines.length).toBeGreaterThan(400);
  });

  it("sends English↔Arabic a short context: clinical terms only, no dialect list, no benefit acronyms", () => {
    const enAr = (a: string, b: string, userTerms: ReturnType<typeof userGlossaryToTerms> = []) => {
      const pack = packTermsForPair(a, b);
      return mergeSonioxXInterpreterContext({
        dialect: buildStableDialectContext(a, b),
        packTerms: pack.translationTerms,
        packPins: pack.recognitionPins,
        packLines: pack.glossaryLines,
        userTerms,
        langA: a,
        langB: b,
      });
    };
    const ctx = enAr("en", "ar");
    const blob = JSON.stringify(ctx);
    expect(blob.length).toBeGreaterThan(200);
    expect(blob.length).toBeLessThan(6_000);
    expect(JSON.stringify(enAr("ar", "en"))).toBe(blob);
    expect(ctx.text).toBeUndefined();
    expect(ctx.terms).toBeUndefined();
    expect(blob).not.toMatch(/Yemeni|Levantine|Hassaniya|شلون|بزاف|واش/);
    expect(blob).not.toMatch(/Spanish|family bucket|What the fuck|thank you for calling/i);

    const find = (src: string) => ctx.translation_terms?.find((t) => t.source.toLowerCase() === src.toLowerCase());
    for (const en of ["CPR", "MRI", "CT", "sonogram", "ultrasound", "stroke"]) {
      expect(find(en), en).toBeDefined();
    }
    for (const blocked of ["TANF", "SNAP", "EBT", "SSI", "CHIP", "appointment", "Felony", "Car insurance", "I will come", "cum", "blood pressure", "prescription", "Bail"]) {
      expect(find(blocked), blocked).toBeUndefined();
    }
    expect(ctx.general?.some((kv) => kv.key === "call_opening")).toBe(false);
    expect(ctx.general?.find((kv) => kv.key === "arabic_translation")?.value).toBe("Modern Standard Arabic");
    expect(find("sonogram")?.target).toBe("تصوير بالموجات فوق الصوتية");
    expect(find("تصوير بالموجات فوق الصوتية")?.target).toMatch(/sonogram/i);
    const sources = (ctx.translation_terms ?? []).map((t) => t.source.toLowerCase());
    expect(new Set(sources).size).toBe(sources.length);

    const user = userGlossaryToTerms(
      [
        { term: "MRI", translation: "الرنين المغناطيسي", sourceLanguage: "en", targetLanguage: "ar" },
        { term: "Photo ID", translation: "بطاقة هوية تحمل صورة شخصية" },
      ],
      "en",
      "ar",
    );
    const withUser = enAr("en", "ar", user);
    expect(withUser.translation_terms?.slice(0, 4)).toEqual(user);
    expect(withUser.translation_terms?.filter((t) => t.source === "MRI")).toEqual([
      { source: "MRI", target: "الرنين المغناطيسي" },
    ]);
  });

  it("loads the en-es medical pack both directions", () => {
    const pack = packTermsForPair("en", "es");
    expect(pack.translationTerms.some((t) => t.source === "CPR" && t.target === "reanimación cardiopulmonar")).toBe(
      true,
    );
    expect(pack.translationTerms.some((t) => t.source === "reanimación cardiopulmonar" && t.target === "CPR")).toBe(
      true,
    );
    expect(pack.glossaryLines.length).toBeGreaterThan(400);
  });

  it("loads the enlarged en-pt pack both directions without changing other pairs", () => {
    const pt = packTermsForPair("en", "pt");
    expect(pt.glossaryLines.length).toBeGreaterThan(1000);
    expect(pt.translationTerms.some((t) => t.source === "Immigration status" && t.target === "status migratório")).toBe(
      true,
    );
    expect(pt.translationTerms.some((t) => t.source === "CPR" && t.target === "RCP")).toBe(true);
    expect(pt.translationTerms.some((t) => t.source === "RCP" && t.target === "CPR")).toBe(true);
    expect(pt.translationTerms.some((t) => t.source === "Abdominal Pain" && /dor abdominal/i.test(t.target))).toBe(
      true,
    );
    expect(pt.translationTerms.some((t) => t.source === "alimony" && /pensão/i.test(t.target))).toBe(true);
    expect(pt.translationTerms.some((t) => t.source === "Accident claim")).toBe(true);
    // Other pairs must stay in their catalog ballpark (PT-only Excel merge + safe cross-fill).
    expect(packTermsForPair("en", "es").glossaryLines.length).toBeGreaterThan(400);
    expect(packTermsForPair("en", "es").glossaryLines.length).toBeLessThan(1200);
    expect(packTermsForPair("en", "ar").glossaryLines.length).toBeGreaterThan(400);
    expect(packTermsForPair("en", "ar").glossaryLines.length).toBeLessThan(1200);
    expect(packTermsForPair("en", "ja").glossaryLines.length).toBeGreaterThan(400);
    expect(packTermsForPair("en", "ja").glossaryLines.length).toBeLessThan(1200);
  });

  it("loads the en-fr pack both directions like other priority pairs", () => {
    const pack = packTermsForPair("en", "fr");
    expect(pack.glossaryLines.length).toBeGreaterThan(400);
    expect(pack.translationTerms.some((t) => t.source === "CPR" && t.target === "RCP")).toBe(true);
    expect(pack.translationTerms.some((t) => t.source === "RCP" && t.target === "CPR")).toBe(true);
    expect(pack.translationTerms.some((t) => t.source === "MRI" && t.target === "IRM")).toBe(true);
    expect(
      pack.translationTerms.some((t) => t.source === "Immigration status" && /statut migratoire/i.test(t.target)),
    ).toBe(true);
    expect(pack.translationTerms.some((t) => t.source === "Car insurance" && /assurance/i.test(t.target))).toBe(true);
  });

  it("keeps en-pt Soniox context inside the non-JA budget", () => {
    const dialect = buildStableDialectContext("en", "pt");
    const pack = packTermsForPair("en", "pt");
    const ctx = mergeSonioxXInterpreterContext({
      dialect,
      packTerms: pack.translationTerms,
      packPins: pack.recognitionPins,
      packLines: pack.glossaryLines,
      userTerms: [],
      langA: "en",
      langB: "pt",
    });
    const n = JSON.stringify(ctx).length;
    expect(n).toBeLessThanOrEqual(SONIOX_X_CONTEXT_SAFE_CHARS);
    expect(n).toBeLessThan(6_000);
    expect(ctx.text).toBeUndefined();
    expect(ctx.terms).toBeUndefined();
    for (const en of ["cpr", "mri", "sonogram"] as const) {
      expect(
        ctx.translation_terms?.some((t) => t.source.toLowerCase() === en),
        `${en} missing; chars=${n}`,
      ).toBe(true);
    }
    expect(ctx.translation_terms?.some((t) => t.source === "Immigration status")).toBe(false);
    expect(ctx.translation_terms?.some((t) => t.source === "Car insurance")).toBe(false);
  });

  it("pins high-value Spanish medical terms inside the Soniox budget", () => {
    const dialect = buildStableDialectContext("en", "es");
    const pack = packTermsForPair("en", "es");
    const ctx = mergeSonioxXInterpreterContext({
      dialect,
      packTerms: pack.translationTerms,
      packPins: pack.recognitionPins,
      packLines: pack.glossaryLines,
      userTerms: [],
      langA: "en",
      langB: "es",
    });
    const n = JSON.stringify(ctx).length;
    expect(n).toBeLessThanOrEqual(SONIOX_X_CONTEXT_SAFE_CHARS);
    expect(n).toBeLessThan(6_000);
    expect(ctx.text).toBeUndefined();
    for (const en of ["cpr", "mri", "sonogram"] as const) {
      expect(
        ctx.translation_terms?.some((t) => t.source.toLowerCase() === en),
        `${en} missing; chars=${n}`,
      ).toBe(true);
    }
    const sono = ctx.translation_terms?.find((t) => t.source.toLowerCase() === "sonogram");
    expect(sono?.target).toBe("ecografía");
    expect(sono?.target ?? "").not.toMatch(/sonogram/i);
    expect(ctx.general?.find((kv) => kv.key === "spanish_translation")?.value).toBe(
      "Neutral standard Spanish",
    );
    expect(ctx.terms).toBeUndefined();
    expect(ctx.general?.some((kv) => kv.key === "call_opening")).toBe(false);
  });

  it("loads the en-de medical pack both directions", () => {
    const pack = packTermsForPair("en", "de");
    expect(pack.translationTerms.some((t) => t.source === "CPR" && /Herz-Lungen-Wiederbelebung|Wiederbelebung/.test(t.target))).toBe(
      true,
    );
    expect(pack.translationTerms.some((t) => t.source === "Sonogram")).toBe(true);
    expect(pack.translationTerms.some((t) => t.source === "MRI")).toBe(true);
    expect(pack.glossaryLines.length).toBeGreaterThan(400);
  });

  it("pins high-value German medical terms inside the Soniox budget", () => {
    const dialect = buildStableDialectContext("en", "de");
    const pack = packTermsForPair("en", "de");
    const ctx = mergeSonioxXInterpreterContext({
      dialect,
      packTerms: pack.translationTerms,
      packPins: pack.recognitionPins,
      packLines: pack.glossaryLines,
      userTerms: [],
      langA: "en",
      langB: "de",
    });
    const n = JSON.stringify(ctx).length;
    expect(n).toBeLessThanOrEqual(SONIOX_X_CONTEXT_SAFE_CHARS);
    expect(n).toBeLessThan(6_000);
    expect(ctx.text).toBeUndefined();
    for (const en of ["cpr", "mri", "sonogram"] as const) {
      expect(
        ctx.translation_terms?.some((t) => t.source.toLowerCase() === en),
        `${en} missing; chars=${n}`,
      ).toBe(true);
    }
    expect(ctx.general?.find((kv) => kv.key === "german_translation")?.value).toBe("Standard High German");
  });

  it("loads the en-pl medical pack both directions", () => {
    const pack = packTermsForPair("en", "pl");
    expect(pack.translationTerms.some((t) => t.source === "CPR" && t.target === "resuscytacja krążeniowo-oddechowa")).toBe(
      true,
    );
    expect(
      pack.translationTerms.some((t) => t.source === "resuscytacja krążeniowo-oddechowa" && t.target === "CPR"),
    ).toBe(true);
    expect(pack.glossaryLines.length).toBeGreaterThan(400);
  });

  it("pins high-value Polish medical terms inside the Soniox budget", () => {
    const dialect = buildStableDialectContext("en", "pl");
    const pack = packTermsForPair("en", "pl");
    const ctx = mergeSonioxXInterpreterContext({
      dialect,
      packTerms: pack.translationTerms,
      packPins: pack.recognitionPins,
      packLines: pack.glossaryLines,
      userTerms: [],
      langA: "en",
      langB: "pl",
    });
    const n = JSON.stringify(ctx).length;
    expect(n).toBeLessThanOrEqual(SONIOX_X_CONTEXT_SAFE_CHARS);
    expect(n).toBeLessThan(6_000);
    expect(ctx.text).toBeUndefined();
    for (const en of ["cpr", "mri", "sonogram"] as const) {
      expect(
        ctx.translation_terms?.some((t) => t.source.toLowerCase() === en),
        `${en} missing; chars=${n}`,
      ).toBe(true);
    }
    const sono = ctx.translation_terms?.find((t) => t.source.toLowerCase() === "sonogram");
    expect(sono?.target).toBe("ultrasonografia");
    expect(sono?.target ?? "").not.toMatch(/sonogram/i);
    expect(ctx.general?.find((kv) => kv.key === "polish_translation")?.value).toBe("Standard Polish");
  });

  it("loads the en-ja medical, legal, and auto pack both directions", () => {
    const pack = packTermsForPair("en", "ja");
    expect(pack.translationTerms.some((t) => t.source === "CPR" && t.target === "心肺蘇生")).toBe(true);
    expect(pack.translationTerms.some((t) => t.source === "心肺蘇生" && t.target === "CPR")).toBe(true);
    expect(pack.translationTerms.some((t) => t.source === "Sonogram" && t.target === "超音波画像")).toBe(true);
    expect(pack.translationTerms.some((t) => t.source === "MRI" && t.target === "磁気共鳴画像")).toBe(true);
    expect(pack.translationTerms.some((t) => t.source === "Immigration status" && t.target === "在留資格")).toBe(true);
    expect(pack.translationTerms.some((t) => t.source === "Felony" && t.target === "重罪")).toBe(true);
    expect(pack.translationTerms.some((t) => t.source === "Pro bono")).toBe(true);
    expect(pack.translationTerms.some((t) => t.source === "Car insurance" && t.target === "自動車保険")).toBe(true);
    expect(pack.translationTerms.some((t) => t.source === "Car accident" && t.target === "自動車事故")).toBe(true);
    expect(pack.translationTerms.some((t) => t.source === "Insurance claim" && t.target === "保険金請求")).toBe(true);
    expect(pack.glossaryLines.length).toBeGreaterThan(400);
  });

  it("keeps the Japanese Soniox context lean so JA speech is not silenced", () => {
    const dialect = buildStableDialectContext("en", "ja");
    const pack = packTermsForPair("en", "ja");
    const ctx = mergeSonioxXInterpreterContext({
      dialect,
      packTerms: pack.translationTerms,
      packPins: pack.recognitionPins,
      packLines: pack.glossaryLines,
      userTerms: [],
      langA: "en",
      langB: "ja",
    });
    const n = JSON.stringify(ctx).length;
    expect(n).toBeLessThanOrEqual(SONIOX_X_JA_CONTEXT_SAFE_CHARS);
    expect(n).toBeLessThan(6_500);
    // Far under the old ~9k dump that silenced Japanese speech.
    expect(n).toBeLessThan(7_500);
    // No bulk English=Japanese text dump (that locks LID onto English).
    expect(ctx.text ?? "").not.toMatch(/Bidirectional medical glossary/);
    for (const en of ["cpr", "mri", "sonogram"] as const) {
      expect(
        ctx.translation_terms?.some((t) => t.source.toLowerCase() === en),
        `${en} missing; chars=${n}`,
      ).toBe(true);
    }
    expect(ctx.translation_terms?.some((t) => t.source === "Immigration status")).toBe(false);
    expect(ctx.translation_terms?.some((t) => t.source === "Car insurance")).toBe(false);
    const sono = ctx.translation_terms?.find((t) => t.source.toLowerCase() === "sonogram");
    expect(sono?.target).toBe("超音波画像");
    expect(ctx.general?.find((kv) => kv.key === "japanese_translation")?.value).toBe("Standard Japanese");
    expect(JSON.stringify(ctx.general)).not.toMatch(/silence|blank for Japanese/i);
    expect(ctx.terms).toBeUndefined();
  });

  it("keeps legal pack rows local and does not send them as session context", () => {
    for (const [a, b] of [
      ["en", "ar"],
      ["en", "es"],
      ["en", "pt"],
      ["en", "pl"],
      ["en", "de"],
      ["en", "it"],
      ["en", "ja"],
      ["en", "fr"],
    ] as const) {
      const pack = packTermsForPair(a, b);
      expect(pack.translationTerms.some((t) => t.source === "Immigration status")).toBe(true);
      expect(pack.translationTerms.some((t) => t.source === "Felony")).toBe(true);
      expect(pack.translationTerms.some((t) => t.source === "Pro bono")).toBe(true);
      const dialect = buildStableDialectContext(a, b);
      const ctx = mergeSonioxXInterpreterContext({
        dialect,
        packTerms: pack.translationTerms,
        packPins: pack.recognitionPins,
        packLines: pack.glossaryLines,
        userTerms: [],
        langA: a,
        langB: b,
      });
      expect(JSON.stringify(ctx).length).toBeLessThan(6_000);
      expect(ctx.text).toBeUndefined();
      expect(ctx.terms).toBeUndefined();
      const sent = ctx.translation_terms ?? [];
      expect(sent.some((t) => t.source === "Immigration status")).toBe(false);
      expect(sent.some((t) => t.source === "Felony")).toBe(false);
      expect(sent.some((t) => t.source === "Pro bono")).toBe(false);
      const packHasClinical = pack.translationTerms.some((t) => /^(cpr|mri|sonogram)$/i.test(t.source));
      if (packHasClinical) {
        expect(sent.some((t) => /^(cpr|mri|sonogram)$/i.test(t.source))).toBe(true);
      }
    }
  });

  it("keeps auto-insurance pack rows local and does not send them as session context", () => {
    for (const [a, b] of [
      ["en", "ar"],
      ["en", "es"],
      ["en", "pt"],
      ["en", "pl"],
      ["en", "de"],
      ["en", "it"],
      ["en", "ja"],
      ["en", "fr"],
    ] as const) {
      const pack = packTermsForPair(a, b);
      expect(pack.translationTerms.some((t) => t.source === "Car insurance")).toBe(true);
      expect(pack.translationTerms.some((t) => t.source === "Car accident")).toBe(true);
      expect(pack.translationTerms.some((t) => t.source === "Insurance claim")).toBe(true);
      const dialect = buildStableDialectContext(a, b);
      const ctx = mergeSonioxXInterpreterContext({
        dialect,
        packTerms: pack.translationTerms,
        packPins: pack.recognitionPins,
        packLines: pack.glossaryLines,
        userTerms: [],
        langA: a,
        langB: b,
      });
      expect(JSON.stringify(ctx).length).toBeLessThan(6_000);
      expect(ctx.text).toBeUndefined();
      const sent = ctx.translation_terms ?? [];
      expect(sent.some((t) => t.source === "Car insurance")).toBe(false);
      expect(sent.some((t) => t.source === "Car accident")).toBe(false);
      expect(sent.some((t) => t.source === "Insurance claim")).toBe(false);
      expect(sent.some((t) => /TANF|SNAP/i.test(t.source))).toBe(false);
    }
  });
});

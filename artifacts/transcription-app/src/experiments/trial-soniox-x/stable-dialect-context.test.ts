import { describe, expect, it } from "vitest";
import { languages } from "./languages";
import {
  STABLE_WRITTEN_DIALECT,
  buildStableDialectContext,
  dialectPinsCoverOfficialLanguages,
} from "./stable-dialect-context";

describe("stable dialect pins", () => {
  it("covers every official Soniox live-demo language", () => {
    expect(dialectPinsCoverOfficialLanguages()).toBe(true);
    expect(Object.keys(STABLE_WRITTEN_DIALECT).sort()).toEqual(
      languages.map((lang) => lang.code).sort(),
    );
  });

  it("uses a short register label, not an instruction", () => {
    expect(STABLE_WRITTEN_DIALECT.ar).toBe("Modern Standard Arabic");
    expect(STABLE_WRITTEN_DIALECT.es).toBe("Neutral standard Spanish");
    expect(STABLE_WRITTEN_DIALECT.fr).toBe("Standard French");
    expect(STABLE_WRITTEN_DIALECT.de).toBe("Standard High German");
    expect(STABLE_WRITTEN_DIALECT.pl).toBe("Standard Polish");
    expect(STABLE_WRITTEN_DIALECT.en).toBe("Standard English");
    expect(STABLE_WRITTEN_DIALECT.ja).toBe("Standard Japanese");
    for (const value of Object.values(STABLE_WRITTEN_DIALECT)) {
      expect(value.length).toBeLessThan(40);
      expect(value).not.toMatch(/never|must|column/i);
    }
  });

  it("gives English and Arabic the same short context either way around", () => {
    const ctx = buildStableDialectContext("ar", "en");
    const blob = JSON.stringify(ctx);
    expect(blob).toBe(JSON.stringify(buildStableDialectContext("en", "ar")));
    expect(ctx.general?.map((row) => row.key)).toEqual([
      "domain",
      "languages",
      "arabic_translation",
      "english_translation",
    ]);
    expect(ctx.text).toBeUndefined();
    expect(ctx.terms).toBeUndefined();
    expect(ctx.translation_terms).toBeUndefined();
    expect(ctx.general?.find((row) => row.key === "languages")?.value).toBe("Arabic and English");
    expect(ctx.general?.find((row) => row.key === "arabic_translation")?.value).toBe(
      "Modern Standard Arabic",
    );
    expect(ctx.general?.find((row) => row.key === "english_translation")?.value).toBe("Standard English");
    expect(blob).not.toMatch(/Yemeni|Iraqi|Gulf|Levantine|Egyptian|شلون|بزاف|instructions|الفصحى/);
  });

  it("stays a few short labels for any pair", () => {
    const ctx = buildStableDialectContext("ar", "fr");
    const blob = JSON.stringify(ctx);
    expect(blob.length).toBeLessThan(500);
    expect(ctx.general?.length).toBe(4);
    expect(ctx.general?.find((row) => row.key === "languages")?.value).toBe("Arabic and French");
    expect(ctx.general?.find((row) => row.key === "arabic_translation")?.value).toBe(
      "Modern Standard Arabic",
    );
    expect(ctx.general?.find((row) => row.key === "french_translation")?.value).toBe("Standard French");
    expect(ctx.text).toBeUndefined();
    expect(ctx.terms).toBeUndefined();
    expect(ctx.translation_terms).toBeUndefined();
    expect(blob).not.toMatch(/Never|Yemeni|next time|Sonogram/i);
  });

  it("pins Spanish, French, German, and Polish with a short label only", () => {
    const es = buildStableDialectContext("es", "en");
    expect(es.general?.find((row) => row.key === "spanish_translation")?.value).toBe(
      "Neutral standard Spanish",
    );
    expect(es.text).toBeUndefined();
    expect(es.translation_terms).toBeUndefined();

    const fr = buildStableDialectContext("fr", "pl");
    expect(fr.general?.find((row) => row.key === "french_translation")?.value).toBe("Standard French");
    expect(fr.general?.find((row) => row.key === "polish_translation")?.value).toBe("Standard Polish");
    expect(fr.text).toBeUndefined();

    const de = buildStableDialectContext("de", "en");
    expect(de.general?.find((row) => row.key === "german_translation")?.value).toBe(
      "Standard High German",
    );
    expect(de.translation_terms).toBeUndefined();
  });
});

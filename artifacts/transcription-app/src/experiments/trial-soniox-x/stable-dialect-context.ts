/**
 * Trial · Soniox X only.
 *
 * Soniox context is a hint about what the call is, not a prompt. Long
 * instructions and word lists get treated as speech the model is about to
 * hear, and a wrong first spelling can stick for the rest of the session.
 * https://soniox.com/docs/stt/concepts/context
 *
 * This sends a few short labels: the domain, the two languages, and the
 * written register for each translation. No dialect word list, no essays.
 * Originals stay whatever Soniox heard. There is one `ar` code; dialect
 * identification is the model's, not a list we send.
 */
import { languages } from "./languages";

export type SonioxStartContext = {
  general?: { key: string; value: string }[];
  text?: string;
  terms?: string[];
  translation_terms?: { source: string; target: string }[];
};

/** Short translation-register label. Not an instruction paragraph. */
const REGISTER_LABEL: Record<string, string> = {
  ar: "Modern Standard Arabic",
  zh: "Standard Mandarin",
  nl: "Standard Dutch",
  en: "Standard English",
  fr: "Standard French",
  de: "Standard High German",
  hi: "Standard Hindi",
  it: "Standard Italian",
  ja: "Standard Japanese",
  ko: "Standard Korean",
  fa: "Standard Persian",
  pl: "Standard Polish",
  pt: "Standard Portuguese",
  ru: "Standard Russian",
  es: "Neutral standard Spanish",
  tr: "Standard Turkish",
  vi: "Standard Vietnamese",
};

export const STABLE_WRITTEN_DIALECT: Record<string, string> = Object.fromEntries(
  languages.map((lang) => [lang.code, REGISTER_LABEL[lang.code] ?? `Standard ${lang.name}`]),
);

const LANG_NAME: Record<string, string> = Object.fromEntries(
  languages.map((lang) => [lang.code, lang.name]),
);

function langBase(code: string): string {
  return (code || "").split("-")[0]?.toLowerCase() ?? "";
}

function pinFor(code: string): string {
  const base = langBase(code);
  return STABLE_WRITTEN_DIALECT[base] ?? `Standard ${LANG_NAME[base] ?? base}`;
}

function translationKey(code: string): string {
  const name = (LANG_NAME[langBase(code)] ?? langBase(code)).toLowerCase().replace(/\s+/g, "_");
  return `${name}_translation`;
}

export function isEnglishArabicPair(langA: string, langB: string): boolean {
  const a = langBase(langA);
  const b = langBase(langB);
  return (a === "en" && b === "ar") || (a === "ar" && b === "en");
}

/**
 * Pair-scoped Soniox context. Same shape for every language: domain, the two
 * language names, and one short translation-register label each. Order does
 * not depend on which side of the picker was chosen first.
 */
export function buildStableDialectContext(langA: string, langB: string): SonioxStartContext {
  const codes = [...new Set([langBase(langA), langBase(langB)].filter(Boolean))].sort();
  const general: { key: string; value: string }[] = [
    { key: "domain", value: "Telephone and video interpreting" },
    {
      key: "languages",
      value: codes.map((code) => LANG_NAME[code] ?? code).join(" and "),
    },
  ];
  for (const code of codes) {
    general.push({ key: translationKey(code), value: pinFor(code) });
  }
  return { general };
}

export function dialectPinsCoverOfficialLanguages(): boolean {
  return languages.every((lang) => Boolean(STABLE_WRITTEN_DIALECT[lang.code]));
}

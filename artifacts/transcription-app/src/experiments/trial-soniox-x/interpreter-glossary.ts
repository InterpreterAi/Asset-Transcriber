/**
 * Trial · Soniox X interpreter glossary.
 *
 * Official Soniox context (session start only):
 * https://soniox.com/docs/stt/concepts/context
 * https://github.com/soniox/soniox_examples/tree/master/speech_to_text
 *
 * English is the pivot. Each pair is `en-<lang>` with `{ "en", "<lang>" }`.
 * The Soniox session gets the user's glossary plus a small clinical set as
 * translation_terms. The rest of the pack stays local and is not sent: a long
 * word list makes similar sounds stick to one spelling for the whole call.
 * Hard limit ~10,000 chars.
 */
import type { SonioxStartContext } from "./stable-dialect-context";
import pack from "./interpreter-glossary.json";
import { meaningLockPinPairs } from "./meaning-locks";

/** Soniox hard cap is about 10,000 characters / 8,000 tokens. Stay just under it. */
export const SONIOX_X_CONTEXT_SAFE_CHARS = 9_900;
/**
 * English↔Japanese must stay lean. Dumping the full ~9k English medical glossary
 * into Soniox `text` locks LID onto English so Japanese speech is dropped.
 * Keep priority translation_terms + intro only — no bulk glossary line dump.
 * Romaji is client-side display only.
 */
export const SONIOX_X_JA_CONTEXT_SAFE_CHARS = 6_000;

export function sonioxContextCharLimit(langA: string, langB: string): number {
  const a = (langA || "").split("-")[0]?.toLowerCase() ?? "";
  const b = (langB || "").split("-")[0]?.toLowerCase() ?? "";
  if (a === "ja" || b === "ja") return SONIOX_X_JA_CONTEXT_SAFE_CHARS;
  return SONIOX_X_CONTEXT_SAFE_CHARS;
}

/**
 * Unambiguous clinical words. Sent as translation_terms only, never as
 * recognition `terms`. Short benefit acronyms (TANF, SNAP, SSI, …) are not
 * here: a close sound was sticking to that spelling for the rest of the call.
 */
export const CLINICAL_SESSION_SOURCES = new Set(
  [
    "cpr",
    "ct",
    "mri",
    "ecg",
    "eeg",
    "iud",
    "ultrasound",
    "sonogram",
    "mammogram",
    "mammography",
    "stroke",
  ].map((w) => w.toLowerCase()),
);

export function isJapaneseSonioxPair(langA: string, langB: string): boolean {
  const a = (langA || "").split("-")[0]?.toLowerCase() ?? "";
  const b = (langB || "").split("-")[0]?.toLowerCase() ?? "";
  return a === "ja" || b === "ja";
}

export type GlossaryTerm = { source: string; target: string };
type PackEntry = Record<string, string>;
type PackFile = { pairs: Record<string, PackEntry[]> };

const PACK = pack as PackFile;

const US_SPELLING: Record<string, string[]> = {
  anaesthesia: ["anesthesia"],
  anaesthesiologist: ["anesthesiologist"],
  anaesthesiology: ["anesthesiology"],
  gynaecologist: ["gynecologist"],
  faeces: ["feces"],
  "caesarian section": ["cesarean section"],
};

const CLINICAL_SINGLE = new Set(
  [
    "stroke",
    "seizure",
    "diabetes",
    "asthma",
    "epilepsy",
    "defibrillator",
    "hemorrhage",
    "miscarriage",
    "ultrasound",
    "hysterectomy",
    "episiotomy",
    "endometriosis",
    "mammogram",
    "mammography",
    "vasectomy",
    "prostate",
    "meningitis",
    "pneumonia",
    "measles",
    "mumps",
    "rubella",
    "tetanus",
    "polio",
    "malaria",
    "jaundice",
    "anesthesia",
    "anaesthesia",
    "insulin",
    "penicillin",
    "ibuprofen",
    "nebulizer",
    "sonogram",
    "colonoscopy",
    "endoscopy",
    "laparoscopy",
    "appendectomy",
    "appendicitis",
    "asphyxia",
    "emphysema",
    "tuberculosis",
    "andropause",
  ].map((w) => w.toLowerCase()),
);

/** Highest-priority legal pins — kept small so medical abbreviations still fit. */
const LEGAL_PRIORITY = new Set(
  [
    "immigration status",
    "felony",
    "misdemeanor",
    "pro bono",
    "attorney",
    "lawyer",
    "asylum",
    "deportation",
    "green card",
    "visa",
    "restraining order",
    "power of attorney",
    "public defender",
    "legal aid",
  ].map((w) => w.toLowerCase()),
);

/** A few courtroom words. Score sits under the must-keep legal pins. Not sent on Japanese. */
const SPOKEN_LEGAL = new Set(
  ["bail", "warrant", "probation", "not guilty", "custody", "public defender"].map((w) => w.toLowerCase()),
);

/**
 * Words said on almost every medical call. Packed ahead of the long tail so
 * they survive the context cap. Japanese stays on its own lean list.
 */
const SPOKEN_MEDICAL = new Set(
  [
    "diabetes",
    "insulin",
    "high blood pressure",
    "infection",
    "asthma",
    "inhaler",
    "seizure",
    "emergency room",
    "prenatal",
    "headache",
    "fever",
    "antibiotic",
    "allergy",
    "surgery",
    "prescription",
  ].map((w) => w.toLowerCase()),
);

/** Benefit programs. Score sits under legal pins so they do not push Pro bono out. */
const BENEFIT_GLOSSARY = new Set(
  ["tanf", "snap", "ebt", "medicaid", "medicare", "wic", "ssi", "ssdi", "chip", "sliding fee scale"],
);

const LEGAL_SINGLE = new Set(
  [
    ...LEGAL_PRIORITY,
    "naturalization",
    "immigration court",
    "court",
    "judge",
    "hearing",
    "trial",
    "bail",
    "warrant",
    "subpoena",
    "affidavit",
    "guilty",
    "not guilty",
    "sentence",
    "probation",
    "parole",
    "plaintiff",
    "defendant",
    "witness",
    "testimony",
    "evidence",
    "charges",
    "indictment",
    "conviction",
    "appeal",
    "lawsuit",
    "settlement",
    "divorce",
    "notary",
    "client",
    "confidentiality",
    "arrest",
    "prosecutor",
    "legal office",
    "consulate",
    "passport",
    "undocumented",
  ].map((w) => w.toLowerCase()),
);

/**
 * Tiny auto-insurance / accident priority set — must stay small so medical + legal
 * still fit under the ~9.9k Soniox budget. Screenshot-critical claim language only.
 */
const AUTO_PRIORITY = new Set(
  [
    "car insurance",
    "car accident",
    "insurance claim",
    "hit and run",
    "police report",
    "deductible",
    "at fault",
    "policy number",
  ].map((w) => w.toLowerCase()),
);

/** Absolute must-keep auto pins (tests + OPI claim intake). Packed before other auto. */
const AUTO_CRITICAL = new Set(
  ["car insurance", "car accident", "insurance claim"].map((w) => w.toLowerCase()),
);

const AUTO_SINGLE = new Set(
  [
    ...AUTO_PRIORITY,
    "auto insurance",
    "claim number",
    "traffic accident",
    "not at fault",
    "total loss",
    "liability insurance",
    "collision coverage",
    "comprehensive coverage",
    "premium",
    "liability",
    "collision",
    "rear-end collision",
    "fender bender",
    "accident report",
    "tow truck",
    "roadside assistance",
    "rental car",
    "body shop",
    "repair shop",
    "totaled",
    "estimate",
    "adjuster",
    "insurance adjuster",
    "license plate",
    "driver's license",
    "registration",
    "vin",
    "airbag",
    "seat belt",
    "whiplash",
    "bodily injury",
    "property damage",
    "uninsured motorist",
    "underinsured motorist",
    "no-fault insurance",
    "glass coverage",
    "windshield",
    "bumper",
    "tire",
    "engine",
    "transmission",
    "brake",
    "speed limit",
    "traffic ticket",
    "dui",
    "dmv",
  ].map((w) => w.toLowerCase()),
);

const LOW_VALUE = new Set(
  [
    "blood",
    "pain",
    "health",
    "rest",
    "hurt",
    "weight",
    "height",
    "nurse",
    "cold",
    "flu",
    "cough",
    "drop",
    "drops",
    "tube",
    "shot",
    "pills",
    "back",
    "hair",
    "hands",
    "heart",
    "eye",
    "ear",
    "mouth",
    "neck",
    "chest",
    "arms",
    "legs",
    "finger",
    "teeth",
    "lips",
    "pressure",
    "breath",
    "sweat",
    "symptoms",
    "patch",
    "block",
    "birth",
    "egg",
    "grip",
    "lice",
    "mucus",
    "rash",
    "tummy",
    "canal",
    "duct",
    "limb",
    "tract",
    "waist",
    "fit",
  ].map((w) => w.toLowerCase()),
);

const RECOGNITION_ABBR =
  /^(ER|CT|MRI|CPR|ECG|EEG|CBC|CAT|IUD|DTP|BCG|FSH|PMS|LOP|ELISA|SGOT|IGE|D&C|WBC|RBC|IVF)$/;

function langBase(code: string): string {
  return (code || "").split("-")[0]?.toLowerCase() ?? "";
}

/** `en-ar` when the workspace pair includes English; otherwise null (no pack yet). */
export function englishPivotPairKey(langA: string, langB: string): string | null {
  const a = langBase(langA);
  const b = langBase(langB);
  if (!a || !b || a === b) return null;
  if (a === "en") return `en-${b}`;
  if (b === "en") return `en-${a}`;
  return null;
}

function otherLangFromPairKey(pairKey: string): string | null {
  const m = /^en-([a-z]{2})$/.exec(pairKey);
  return m?.[1] ?? null;
}

function rowScore(en: string): number {
  const t = en.trim();
  if (BENEFIT_GLOSSARY.has(t.toLowerCase())) return 117;
  if (RECOGNITION_ABBR.test(t) || /^[A-Z]{3,8}$/.test(t)) return 130;
  if (/^(sonogram|ultrasound|mammogram|mammography|stroke)$/i.test(t)) return 125;
  // Pack claim-intake auto pins ahead of broader legal so "Car insurance" survives budget.
  if (AUTO_CRITICAL.has(t.toLowerCase())) return 119;
  if (LEGAL_PRIORITY.has(t.toLowerCase())) return 118;
  if (SPOKEN_LEGAL.has(t.toLowerCase())) return 117;
  if (SPOKEN_MEDICAL.has(t.toLowerCase())) return 116;
  if (AUTO_PRIORITY.has(t.toLowerCase())) return 116;
  if (LEGAL_SINGLE.has(t.toLowerCase())) return 95;
  if (AUTO_SINGLE.has(t.toLowerCase())) return 93;
  if (CLINICAL_SINGLE.has(t.toLowerCase())) return 90;
  if (/^[A-Z]{2,8}\s+\S/.test(t)) return 50;
  const words = t.split(/\s+/).filter(Boolean).length;
  if (words >= 3) return 85;
  if (words === 2) return 60;
  if (LOW_VALUE.has(t.toLowerCase())) return 8;
  return 36;
}

function isRecognitionPin(en: string): boolean {
  const t = en.trim();
  return RECOGNITION_ABBR.test(t) || /^[A-Z]{3,8}$/.test(t);
}

function uniqueRows(rows: PackEntry[], other: string): { en: string; tgt: string }[] {
  const out: { en: string; tgt: string }[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const en = `${row.en ?? ""}`.trim();
    const tgt = `${row[other] ?? ""}`.trim();
    if (!en || !tgt) continue;
    const k = en.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    out.push({ en, tgt });
    if (CLINICAL_SINGLE.has(k) && en !== k) {
      out.push({ en: k, tgt });
    }
    for (const alias of US_SPELLING[k] ?? []) {
      if (seen.has(alias.toLowerCase())) continue;
      seen.add(alias.toLowerCase());
      out.push({ en: alias, tgt });
    }
  }
  out.sort((a, b) => rowScore(b.en) - rowScore(a.en) || a.en.localeCompare(b.en));
  return out;
}

export function packTermsForPair(
  langA: string,
  langB: string,
): {
  translationTerms: GlossaryTerm[];
  recognitionPins: string[];
  glossaryLines: string[];
} {
  const key = englishPivotPairKey(langA, langB);
  const other = key ? otherLangFromPairKey(key) : null;
  const rows = key ? uniqueRows(PACK.pairs[key] ?? [], other ?? "") : [];

  const translationTerms: GlossaryTerm[] = [];
  const recognitionPins: string[] = [];
  const glossaryLines: string[] = [];
  const seenPin = new Set<string>();

  for (const row of rows) {
    translationTerms.push({ source: row.en, target: row.tgt });
    translationTerms.push({ source: row.tgt, target: row.en });
    if (!LOW_VALUE.has(row.en.toLowerCase())) {
      glossaryLines.push(`${row.en}=${row.tgt}`);
    }
    if (isRecognitionPin(row.en) && !seenPin.has(row.en.toLowerCase())) {
      seenPin.add(row.en.toLowerCase());
      recognitionPins.push(row.en);
    }
  }

  return { translationTerms, recognitionPins, glossaryLines };
}

/** Both directions of the small clinical set, in pack order. */
function clinicalPackTerms(langA: string, langB: string): GlossaryTerm[] {
  const pack = packTermsForPair(langA, langB).translationTerms;
  const out: GlossaryTerm[] = [];
  for (let i = 0; i + 1 < pack.length; i += 2) {
    const en = pack[i]!.source.trim().toLowerCase();
    if (!CLINICAL_SESSION_SOURCES.has(en)) continue;
    out.push(pack[i]!, pack[i + 1]!);
  }
  return out;
}

/** Screen pins: the user's glossary, the two meaning locks, and the clinical set. */
export function displayPinPairs(
  langA: string,
  langB: string,
  userEntries: ReadonlyArray<{
    term?: string;
    translation?: string;
    sourceLanguage?: string | null;
    targetLanguage?: string | null;
  }>,
): GlossaryTerm[] {
  const user = userGlossaryToTerms(userEntries, langA, langB);
  const locks = meaningLockPinPairs(langA, langB);
  const clinical = clinicalPackTerms(langA, langB);
  const out: GlossaryTerm[] = [];
  const seen = new Set<string>();
  for (const t of [...user, ...locks, ...clinical]) {
    const k = `${t.source.toLowerCase()}->${t.target}`;
    if (seen.has(k)) continue;
    if (LOW_VALUE.has(t.source.toLowerCase())) continue;
    seen.add(k);
    out.push(t);
  }
  return out;
}

export function userGlossaryToTerms(
  entries: ReadonlyArray<{
    term?: string;
    translation?: string;
    sourceLanguage?: string | null;
    targetLanguage?: string | null;
  }>,
  langA: string,
  langB: string,
): GlossaryTerm[] {
  const a = langBase(langA);
  const b = langBase(langB);
  const out: GlossaryTerm[] = [];
  const seen = new Set<string>();
  for (const row of entries) {
    const srcLang = langBase(row.sourceLanguage ?? a);
    const tgtLang = langBase(row.targetLanguage ?? b);
    const belongs =
      (srcLang === a && tgtLang === b) ||
      (srcLang === b && tgtLang === a) ||
      (!row.sourceLanguage && !row.targetLanguage);
    if (!belongs) continue;
    const source = `${row.term ?? ""}`.trim();
    const target = `${row.translation ?? ""}`.trim();
    if (!source || !target) continue;
    const k = `${source}->${target}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push({ source, target });
    const back = `${target}->${source}`;
    if (!seen.has(back)) {
      seen.add(back);
      out.push({ source: target, target: source });
    }
  }
  return out;
}

function contextChars(ctx: SonioxStartContext): number {
  return JSON.stringify(ctx).length;
}

function cloneContext(dialect: SonioxStartContext): SonioxStartContext {
  return {
    ...(dialect.general ? { general: dialect.general.map((kv) => ({ ...kv })) } : {}),
    ...(dialect.text ? { text: dialect.text } : {}),
    ...(dialect.terms ? { terms: [...dialect.terms] } : {}),
    ...(dialect.translation_terms ? { translation_terms: dialect.translation_terms.map((t) => ({ ...t })) } : {}),
  };
}

/** English demonyms for interpreter handoff lines (same idea as chunk-v2 STT bias). */
const DEMONYM_BY_BASE: Record<string, string> = {
  ar: "Arabic",
  es: "Spanish",
  en: "English",
  fr: "French",
  de: "German",
  pl: "Polish",
  pt: "Portuguese",
  ru: "Russian",
  zh: "Chinese",
  ja: "Japanese",
  ko: "Korean",
  hi: "Hindi",
  he: "Hebrew",
  fa: "Persian",
  so: "Somali",
  it: "Italian",
  nl: "Dutch",
  tr: "Turkish",
  uk: "Ukrainian",
  ur: "Urdu",
  vi: "Vietnamese",
};

/**
 * Handoff phrases that must never be sent as recognition terms or as a
 * context sentence. Soniox treats them as words it is about to hear, then
 * the final pass replaces the grey text with that sentence.
 */
export function buildInterpreterIntroTerms(langA: string, langB: string): string[] {
  const demonyms = [
    ...new Set(
      [langBase(langA), langBase(langB), "ar", "es"]
        .map((c) => DEMONYM_BY_BASE[c])
        .filter((d): d is string => Boolean(d)),
    ),
  ];
  const terms: string[] = [];
  for (const d of demonyms) {
    terms.push(
      `you're through to the ${d} interpreter`,
      `you are through to the ${d} interpreter`,
      `through to the ${d} interpreter`,
      `${d} interpreter`,
    );
  }
  terms.push(
    "you're through to the interpreter",
    "you are through to the interpreter",
    "you're through",
    "you are through",
    "interpreter",
  );
  return terms;
}

function withInterpreterCallFraming(ctx: SonioxStartContext, langA: string, langB: string): void {
  if (!ctx.general) ctx.general = [];
  const domain = ctx.general.find((kv) => kv.key === "domain");
  if (domain) {
    domain.value = "Telephone and video interpreting (including medical)";
  } else {
    ctx.general.unshift({
      key: "domain",
      value: "Telephone and video interpreting (including medical)",
    });
  }

  // No handoff sentence and no handoff terms. A sentence in context is what the
  // final pass writes, so a correct grey hearing gets replaced by that sentence.
  ctx.general = ctx.general.filter((kv) => kv.key !== "call_opening");

  const intro = new Set(buildInterpreterIntroTerms(langA, langB).map((t) => t.toLowerCase()));
  const terms = (ctx.terms ?? []).filter((t) => !intro.has(t.toLowerCase()));
  if (terms.length > 0) ctx.terms = terms;
  else delete ctx.terms;
}


function fits(ctx: SonioxStartContext, limit: number, reserve = 0): boolean {
  return contextChars(ctx) <= limit - reserve;
}



/**
 * Every pair: short dialect labels, the user's glossary, then the small
 * clinical set as translation_terms. Nothing is added to recognition `terms`.
 * Benefit acronyms and everyday words stay out unless the user saved them.
 */
export function mergeSonioxXInterpreterContext(args: {
  dialect: SonioxStartContext;
  packTerms: GlossaryTerm[];
  packPins: string[];
  packLines?: string[];
  userTerms: GlossaryTerm[];
  langA: string;
  langB: string;
}): SonioxStartContext {
  const limit = sonioxContextCharLimit(args.langA, args.langB);
  const ctx = cloneContext(args.dialect);
  delete ctx.text;
  delete ctx.terms;
  delete ctx.translation_terms;

  const out: GlossaryTerm[] = [];
  ctx.translation_terms = out;
  const sources = new Set<string>();

  const tryAdd = (batch: readonly GlossaryTerm[], cap: number): void => {
    const fresh: GlossaryTerm[] = [];
    const batchSources = new Set<string>();
    for (const t of batch) {
      const k = t.source.trim().toLowerCase();
      if (!k || !t.target.trim() || sources.has(k) || batchSources.has(k)) continue;
      batchSources.add(k);
      fresh.push(t);
    }
    if (fresh.length === 0) return;
    out.push(...fresh);
    if (!fits(ctx, cap)) {
      out.length -= fresh.length;
      return;
    }
    for (const t of fresh) sources.add(t.source.trim().toLowerCase());
  };

  for (const t of args.userTerms) tryAdd([t], Number.POSITIVE_INFINITY);
  const clinical = clinicalPackTerms(args.langA, args.langB);
  for (let i = 0; i + 1 < clinical.length; i += 2) {
    tryAdd([clinical[i]!, clinical[i + 1]!], limit);
  }

  if (out.length === 0) delete ctx.translation_terms;
  withInterpreterCallFraming(ctx, args.langA, args.langB);
  return ctx;
}

import type { GlossaryTerm } from "./interpreter-glossary";
import { phraseSpoken } from "./pin-translation";
import { calmSonioxXRepeatedText, type SonioxXRow } from "./rows-from-tokens";

/**
 * Silence after a finished sentence before its row closes. The better translation
 * shows at this moment and stays, because later speech goes into a new row. When it
 * is the same person going on, the page still shows one bubble.
 */
export const CLOSE_BUBBLE_AFTER_MS = 1500;

/** The server reads this much of a line. A longer one would lose its last words. */
const MAX_POLISH_CHARS = 800;

export function sonioxXPolishKey(row: SonioxXRow, index: number): string {
  return `${index}|${row.speaker ?? ""}|${row.origFinal.trim()}`;
}

export function sonioxXPolishTargetLang(
  origLang: string | undefined,
  langA: string,
  langB: string,
): { sourceLang: string; targetLang: string } {
  const orig = (origLang ?? "").split("-")[0]?.toLowerCase() ?? "";
  const a = langA.split("-")[0]?.toLowerCase() || langA;
  const b = langB.split("-")[0]?.toLowerCase() || langB;
  if (orig && orig === a) return { sourceLang: a, targetLang: b };
  if (orig && orig === b) return { sourceLang: b, targetLang: a };
  return { sourceLang: a, targetLang: b };
}

export function glossaryForPolishLine(
  original: string,
  pairs: readonly GlossaryTerm[],
): GlossaryTerm[] {
  const out: GlossaryTerm[] = [];
  for (const pair of pairs) {
    const source = pair.source.trim();
    if (source.length < 2) continue;
    // Whole words only: "there" is not ER, and "for" is not OR.
    if (!phraseSpoken(original, source)) continue;
    out.push({ source, target: pair.target });
    if (out.length >= 12) break;
  }
  return out;
}

export function shouldRequestSonioxXPolish(original: string): boolean {
  const text = original.trim();
  if (text.length < 8) return false;
  return text.split(/\s+/u).filter(Boolean).length >= 3;
}

/** Bubbles that get the better translation. Only these close early. */
export function sonioxXRowGetsPolish(row: SonioxXRow, langA: string, langB: string): boolean {
  const original = row.origFinal.trim();
  if (!original || row.origPartial || !shouldRequestSonioxXPolish(original)) return false;
  return !sonioxXOriginalMixesLanguages(original, row.spokenLangs, langA, langB);
}

export function sonioxXFitsPolish(row: SonioxXRow): boolean {
  return row.origFinal.trim().length <= MAX_POLISH_CHARS;
}

/** True when the newest bubble has been quiet long enough to close. */
export function shouldCloseBubble(row: SonioxXRow | undefined, quietMs: number, langA: string, langB: string): boolean {
  if (!row?.ended || row.closed || quietMs < CLOSE_BUBBLE_AFTER_MS) return false;
  return sonioxXRowGetsPolish(row, langA, langB);
}

/**
 * Show the better translation only on a bubble that can no longer grow. On an open
 * one it would fall back to the literal text as soon as the person went on.
 */
export function withPolish(
  rows: readonly SonioxXRow[],
  finishedCount: number,
  polished: Readonly<Record<string, string>>,
): SonioxXRow[] {
  return rows.map((row, index) => {
    if (row.origPartial || !(row.closed || index < finishedCount - 1)) return row;
    const text = polished[sonioxXPolishKey(row, index)];
    return text ? { ...row, transFinal: calmSonioxXRepeatedText(text), transPartial: "" } : row;
  });
}

/**
 * Polish rewrites one finished line into one target language.
 * A bubble that mixes the two call languages must keep Soniox two-way output:
 * each spoken language stays translated into the other.
 */
export function sonioxXOriginalMixesLanguages(
  original: string,
  spokenLangs: readonly string[] | undefined,
  langA: string,
  langB: string,
): boolean {
  const langs = new Set((spokenLangs ?? []).map((lang) => lang.split("-")[0]?.toLowerCase()).filter(Boolean));
  if (langs.size > 1) return true;
  const a = langA.split("-")[0]?.toLowerCase() ?? "";
  const b = langB.split("-")[0]?.toLowerCase() ?? "";
  if (a !== "ar" && b !== "ar") return false;
  return /[\u0600-\u06FF]/u.test(original) && /[A-Za-z]/u.test(original);
}

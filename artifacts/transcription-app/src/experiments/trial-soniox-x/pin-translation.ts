/**
 * Trial · Soniox X only.
 *
 * Soniox context cannot hold the whole interpreter list. After tokens arrive
 * (final **or** live partial), pin the translation column to the exact glossary
 * wording when that source phrase is already present in the Original.
 * Does not rewrite the original column. Uses the full local pack + user glossary
 * (`displayPinPairs`), not the 9.9k Soniox session slice.
 */
import type { GlossaryTerm } from "./interpreter-glossary";

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function normalizeSurface(s: string): string {
  return s
    .normalize("NFC")
    .replace(/[\u200B-\u200D\uFEFF]/g, "")
    .replace(/\u00A0/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function phrasePattern(phrase: string): RegExp {
  const words = phrase.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return /(?!)/u;
  const body = words.map(escapeRegex).join("\\s+");
  return new RegExp(`(?<![\\p{L}\\p{M}])${body}(?![\\p{L}\\p{M}])`, "iu");
}

/** Same letters regardless of case, matching what the "iu" regex accepts. */
function foldCase(s: string): string {
  return s.toUpperCase().toLowerCase().replace(/ς/g, "σ");
}

/**
 * The full pack has ~1,700 phrases. Building a regex for each one on every live
 * word froze the page for up to 1.4 s. A plain text search rules out almost all
 * of them first; the regex still makes the final decision.
 */
const foldedWords = new Map<string, string[]>();

function wordsOf(phrase: string): string[] {
  let words = foldedWords.get(phrase);
  if (!words) {
    words = foldCase(phrase).split(/\s+/).filter(Boolean);
    foldedWords.set(phrase, words);
  }
  return words;
}

type Haystack = { text: string; folded: string };
let lastHaystacks: Haystack[] = [];

function haystack(text: string): Haystack {
  const hit = lastHaystacks.find((item) => item.text === text);
  if (hit) return hit;
  const made = { text, folded: foldCase(normalizeSurface(text)) };
  lastHaystacks = [made, ...lastHaystacks.slice(0, 3)];
  return made;
}

function phraseIn(text: string, phrase: string): boolean {
  const p = phrase.trim();
  if (p.length < 2) return false;
  const { folded } = haystack(text);
  if (!wordsOf(p).every((word) => folded.includes(word))) return false;
  return phrasePattern(p).test(normalizeSurface(text));
}

/** Short forms that are also everyday words. They count only when written in capitals. */
const CAPITALS_ONLY = new Set(["ER", "OR", "CAT", "CHIP", "SNAP"]);

/** True when the original really says this glossary phrase. */
export function phraseSpoken(original: string, source: string): boolean {
  const s = source.trim();
  if (CAPITALS_ONLY.has(s)) return new RegExp(`(?<![\\p{L}\\p{M}])${s}(?![\\p{L}\\p{M}])`, "u").test(original);
  return phraseIn(original, s);
}

function lettersOnly(s: string): string {
  return normalizeSurface(s)
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\s]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function originalIsOnlyPhrase(original: string, source: string): boolean {
  const o = lettersOnly(original);
  const s = lettersOnly(source);
  return o.length >= 2 && o === s;
}

function stripSourceKeepPunct(text: string, source: string, target: string): string {
  return text.replace(phrasePattern(source), target);
}

function shouldPinSource(source: string): boolean {
  const t = source.trim();
  // Bare "come" is arrival. Never pin it; "I will come" / "cum" are the explicit forms.
  if (/^(?:come|comes|coming|came)$/i.test(t)) return false;
  if (/^cum$/i.test(t)) return true;
  if (t.length >= 4) return true;
  if (/^[A-Z]{3,8}$/.test(t) || t === "D&C") return true;
  return false;
}

function dedupeAdjacentPreferred(text: string, preferred: string): string {
  const p = preferred.trim();
  if (p.length < 2) return text;
  const esc = escapeRegex(p);
  return text.replace(new RegExp(`(${esc})(\\s+${esc})+`, "gu"), "$1");
}

const rankedByPack = new WeakMap<readonly GlossaryTerm[], GlossaryTerm[]>();

function rankedPairs(pairs: readonly GlossaryTerm[]): GlossaryTerm[] {
  let ranked = rankedByPack.get(pairs);
  if (!ranked) {
    ranked = pairs
      .filter((p) => shouldPinSource(p.source) && p.target.trim().length >= 2)
      .sort((a, b) => b.source.length - a.source.length);
    rankedByPack.set(pairs, ranked);
  }
  return ranked;
}

/**
 * Only two safe cases: the source word was left untranslated, or the whole line is
 * that one term. This used to guess more: when the exact term was missing it
 * replaced another glossary word or the last words of the line. A term is often
 * there in another form (مصابًا بالإمساك), so "chest pain" lost its chest.
 */
export function applyExactGlossaryPins(
  original: string,
  translation: string,
  pairs: readonly GlossaryTerm[],
): string {
  if (!translation.trim() || !original.trim() || pairs.length === 0) return translation;

  const ranked = rankedPairs(pairs);

  let out = translation;
  for (const { source, target } of ranked) {
    if (!phraseSpoken(original, source)) continue;

    out = stripSourceKeepPunct(out, source, target);
    out = dedupeAdjacentPreferred(out, target);

    if (originalIsOnlyPhrase(original, source)) {
      return target;
    }
  }

  return out;
}

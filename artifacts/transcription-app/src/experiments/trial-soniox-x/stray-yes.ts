/**
 * Trial · Soniox X only.
 *
 * In pauses of a long Arabic story Soniox writes a lone "نعم." that nobody said.
 * In the reported calls it always stands alone right after the speaker's own finished
 * statement. Real ones come after the other language, after a question, or inside a
 * sentence ("نعم، عندي طبيب"), and those are never touched.
 */
const YES_IN_TRANSLATION = new Set(["yes", "yeah", "yep", "sí", "si", "oui", "sim", "evet"]);
const ASKS = /^(?:هل|أليس|اليس|ألا|مو|مش)(?=\s)|(?:^|\s)(?:صح|صحيح|موافق|موافقة|ماشي|أوكي|اوكي|تمام)[\s\p{P}]*$/u;

function wordsOf(text: string): string[] {
  return text.split(/[\s\p{P}\p{S}]+/u).filter(Boolean);
}

/** Sentences with their spaces and punctuation. Joined again they give the same text. */
function sentences(text: string): string[] {
  return text.split(/(?<=[.!?؟…])(?=\s)/u);
}

export function isLoneArabicYes(text: string): boolean {
  const words = wordsOf(text);
  return words.length > 0 && words.every((word) => word === "نعم");
}

function isLoneTranslatedYes(text: string): boolean {
  const words = wordsOf(text);
  return words.length > 0 && words.every((word) => YES_IN_TRANSLATION.has(word.toLowerCase()));
}

/** A finished Arabic statement that does not ask for a yes. */
export function isArabicStatement(text: string): boolean {
  const last = sentences(text).filter((part) => wordsOf(part).length > 0).at(-1)?.trim() ?? "";
  if (!/[.!…]["”’)]*$/u.test(last) || ASKS.test(last)) return false;
  return wordsOf(last).filter((word) => /\p{Script=Arabic}/u.test(word)).length >= 3;
}

export type Columns = { orig: string; trans: string };

/** Take each stray "نعم." out of one speaker's bubble, together with its translation. */
export function withoutStrayYes({ orig, trans }: Columns): Columns {
  if (!orig.includes("نعم")) return { orig, trans };
  const kept: string[] = [];
  /** One entry per lone "نعم." in the bubble: true when it is taken out. */
  const strays: boolean[] = [];
  let lastIsStray = false;
  for (const part of sentences(orig)) {
    const lone = isLoneArabicYes(part);
    const stray = lone && isArabicStatement(kept.at(-1) ?? "");
    if (lone) strays.push(stray);
    if (!stray) kept.push(part);
    if (wordsOf(part).length > 0) lastIsStray = stray;
  }
  if (!strays.includes(true)) return { orig, trans };

  const parts = sentences(trans);
  const yeses = parts.flatMap((part, index) => (isLoneTranslatedYes(part) ? [index] : []));
  // Translations arrive in order, so a missing one is always the newest.
  const skip = Math.max(0, yeses.length - strays.length);
  const drop = new Set(yeses.filter((_, n) => n >= skip && strays[n - skip]));
  let cleaned = parts.filter((_, index) => !drop.has(index)).join("");
  // The rewrite can glue it on: "it comes out normal, yes."
  if (lastIsStray && yeses.length < strays.length) cleaned = cleaned.replace(/,\s*(?:yes|yeah)([.!]?)\s*$/iu, "$1");
  return { orig: kept.join(""), trans: cleaned };
}

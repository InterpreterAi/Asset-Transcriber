/**
 * Trial · Soniox X only.
 *
 * Soniox has no switch for filler words, so "uh", "um", "hmm" and breaths come
 * back as words. Remove them from the row before it is shown, saved, or sent to
 * the translation rewrite.
 *
 * Kept on purpose, because they carry meaning:
 * - "uh-huh" / "mhm" / "mm-hmm" (yes), "uh-uh" (no), "uh-oh"
 * - "oh", "ouch", "ah" on its own, and Arabic "آه" at the start of a sentence
 *   (yes in Egyptian, or pain). Mid-sentence "، آه،" is only a hesitation.
 * - "mm" (millimetres) and Arabic "أم" (or / mother)
 * - "um" in Portuguese (a / one) and German (around)
 */

const NOT_AFTER = String.raw`(?<![\p{L}\p{M}\p{N}'’\-])(?<![Mm][Mm]\s)`;
const NOT_BEFORE = String.raw`(?![\p{L}\p{M}\p{N}'’\-])(?!\s+(?:huh|oh)(?![\p{L}]))`;

/** Not a word in any call language we support. */
const ANY_LANGUAGE = [
  "[Uu]h+",
  "[Uu]hm+",
  "[Uu]mm+",
  "[Hh]m+",
  "[Mm]mm+",
  "[Ee]rm+",
  "[Ee]hm+",
  "[Ee]uh+",
  "[ÄäÖö]h+m*",
  "[Ээ]-?э+",
  "[Ээ]м+",
  "[Мм]мм+",
  "אמ{2,}",
  "[أاإ]?م{3,}",
  "[اآأ]{3,}ه*",
  String.raw`[أاإ]مم(?=\s*[،,.…])`,
  "ه+م{3,}",
  String.raw`همم(?=\s*(?:[،,.…؟?!]|$))`,
  String.raw`음(?=\s*[,.…])`,
  String.raw`(?<=[\p{L}\p{N}][،,]?\s+)آه(?=\s*[،,])`,
];

/** Written without spaces around them. */
const UNSPACED = String.raw`えーと|えっと|ええと|呃(?=[，,、…。])`;

const UM = "[Uu]m";
/** Soniox often writes a spoken "uh" as "Ah,". "Ah!" and "Ah." stay. */
const ENGLISH_AH = String.raw`[Aa]h+(?=\s*(?:[,،]|…|\.{2,}))`;
const SPANISH_EH = String.raw`(?<!¿)[Ee]h+(?=\s*(?:,|…|\.{2,}))`;
/** "um" is an ordinary word in these. */
const UM_IS_A_WORD = new Set(["pt", "de", "gl", "la", "lb"]);

function build(units: string[]): RegExp {
  return new RegExp(`${NOT_AFTER}(?:${units.join("|")})${NOT_BEFORE}|${UNSPACED}`, "gu");
}

const RE_PLAIN = build(ANY_LANGUAGE);
const RE_WITH_UM = build([...ANY_LANGUAGE, UM]);
const RE_ENGLISH = build([...ANY_LANGUAGE, UM, ENGLISH_AH]);
const RE_SPANISH = build([...ANY_LANGUAGE, UM, SPANISH_EH]);
/** Only for a translation whose original had a filler: how that filler was translated. */
const TRANSLATED = [
  "[أاإه]م{2,}",
  "أ?آه",
  String.raw`أم(?=\s*[،,])`,
  String.raw`(?:[AaEe]h+|[Hh]um+)(?=\s*[,.…])`,
  String.raw`うーん(?=[、。…])`,
];
const RE_TRANSLATED = build([...ANY_LANGUAGE, ...TRANSLATED]);
const RE_TRANSLATED_WITH_UM = build([...ANY_LANGUAGE, ...TRANSLATED, UM]);

/** Cheap gate: most lines have none of these and never reach the regexes above. */
const MAYBE = /[AaUu]h|[Hh]um|うーん|[Uu]m|[Hh]m|[Mm]mm|[Ee]rm|[Ee]h|[Ee]uh|[ÄäÖö]h|[Ээ][-эм]|[Мм]мм|אממ|مم|[اآأ]{3}|آه|أم|음|え[ーっえ]|呃/u;

const SENTENCE_START = /(?:^|[.!?؟。！？…])["”’)]*\s*$/u;
const COMMA_END = /[,،、，]\s*$/u;
const AFTER = /^\s*(?:(\.{2,}|…)|([,،、，])|([.!?؟。！？]))?/u;
/** A comma after one of these only marked the hesitation: "I need to, um, check". */
const DANGLING_COMMA =
  /(?:^|\s)(?:to|the|a|an|and|of|is|are|was|my|your|his|her|our|their|in|on|at|for|with|from|that|i|it's|إلى|الى|في|من|على|عن|أن|ان|و|de|la|el|que|y)[,،、，]\s*$/iu;

function removeMatches(text: string, re: RegExp): string {
  re.lastIndex = 0;
  let out = "";
  let pos = 0;
  let capitalizeNext = false;

  const emit = (chunk: string) => {
    if (capitalizeNext && /\p{L}/u.test(chunk)) {
      chunk = chunk.replace(/\p{L}/u, (letter) => letter.toUpperCase());
      capitalizeNext = false;
    }
    out += chunk;
  };

  for (let m = re.exec(text); m; m = re.exec(text)) {
    emit(text.slice(pos, m.index));
    pos = m.index + m[0].length;
    const after = AFTER.exec(text.slice(pos));
    const comma = after?.[2];
    const stop = after?.[3];
    pos += after?.[0].length ?? 0;

    if (SENTENCE_START.test(out)) {
      if (/^\p{Lu}/u.test(m[0])) capitalizeNext = true;
    } else if (stop) {
      out = out.replace(/[\s,،、，]+$/u, "") + stop;
    } else if (COMMA_END.test(out)) {
      // "aspirin, uh, ibuprofen" stays a list. "I need to, um, check" does not.
      if (comma && DANGLING_COMMA.test(out)) out = out.replace(/[,،、，]\s*$/u, " ");
    } else if (comma && /\p{N}\s*$/u.test(out)) {
      out = out.trimEnd() + comma;
    }

    const gap = /^\s+/u.exec(text.slice(pos))?.[0] ?? "";
    if (gap && (/\s$/u.test(out) || out === "")) pos += gap.length;
    re.lastIndex = pos;
  }
  emit(text.slice(pos));
  return out;
}

export function hasWords(text: string): boolean {
  return /[\p{L}\p{N}]/u.test(text);
}

function base(lang: string | undefined): string {
  return (lang ?? "").split("-")[0]!.toLowerCase();
}

/** Spoken text without fillers. Returns the same string when there are none. */
export function stripSpokenFillers(text: string, langs: readonly (string | undefined)[] = []): string {
  if (!text || !MAYBE.test(text)) return text;
  const codes = langs.map(base);
  const re = codes.some((code) => UM_IS_A_WORD.has(code))
    ? RE_PLAIN
    : codes.includes("es")
      ? RE_SPANISH
      : codes.includes("en")
        ? RE_ENGLISH
        : RE_WITH_UM;
  return removeMatches(text, re);
}

/**
 * Use only when the original had a filler. Otherwise "آه" or "أم" may be real.
 * `cleaned` is the original after its fillers were removed.
 */
export function stripTranslatedFillers(cleaned: string, text: string, lang?: string): string {
  if (!text || !MAYBE.test(text)) return text;
  // "Um, ouch, my leg": the آه belongs to the spoken "ouch".
  if (/(?<!\p{L})(?:ah+|oh+|ouch|ow)(?!\p{L})/iu.test(cleaned) || /(?<!\p{L})[آا]ه(?!\p{L})/u.test(cleaned)) {
    return stripSpokenFillers(text, [lang]);
  }
  return removeMatches(text, UM_IS_A_WORD.has(base(lang)) ? RE_TRANSLATED : RE_TRANSLATED_WITH_UM);
}

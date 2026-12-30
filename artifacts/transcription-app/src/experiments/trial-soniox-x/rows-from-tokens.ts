import type { Token } from "@soniox/speech-to-text-web";
import { applyFaithfulMeaningFixes } from "./meaning-locks";
import { isArabicStatement, isLoneArabicYes, withoutStrayYes } from "./stray-yes";
import { hasWords, stripSpokenFillers, stripTranslatedFillers } from "./strip-fillers";

/** Same speaker, 10s audio gap → new bubble. */
export const SAME_SPEAKER_PAUSE_MS = 10000;

/** An `<end>` that also closes the row: later speech always opens a new one. */
export type ClosingToken = Token & { closesBubble?: true };

function closesBubble(token: Token | undefined): boolean {
  return (token as ClosingToken | undefined)?.closesBubble === true;
}

export type SonioxXRow = {
  id: string;
  speaker?: string;
  origLang?: string;
  /** The language this bubble is spoken in. Borrowed words do not change it. */
  turnLang?: string;
  /** Language of an "uh" said inside this bubble, so its translation stays here too. */
  fillerLang?: string;
  /** Soniox marked the end of the utterance after the last spoken word. */
  ended?: boolean;
  /** Finished for good. Its better translation can show, and nothing is added to it. */
  closed?: boolean;
  /** Id of the closed row this one carries on from. The page shows both in one bubble. */
  continues?: string;
  /** Every spoken language in this bubble, borrowed words included. */
  spokenLangs?: string[];
  transLang?: string;
  origFinal: string;
  origPartial: string;
  transFinal: string;
  transPartial: string;
  /** When the first word of this row starts. */
  firstOrigMs?: number;
  lastOrigMs?: number;
};

function emptyRow(id: string, speaker?: string): SonioxXRow {
  return {
    id,
    speaker,
    origFinal: "",
    origPartial: "",
    transFinal: "",
    transPartial: "",
  };
}

function speakerId(token: Token): string | undefined {
  const s = token.speaker;
  if (s == null || s === "") return undefined;
  return String(s);
}

function langBase(code: string | undefined): string {
  return (code ?? "").split("-")[0]?.toLowerCase() ?? "";
}

function tokenAudioMs(token: Token): number | undefined {
  const t = token as Token & { start_ms?: number; end_ms?: number };
  if (typeof t.end_ms === "number" && Number.isFinite(t.end_ms)) return t.end_ms;
  if (typeof t.start_ms === "number" && Number.isFinite(t.start_ms)) return t.start_ms;
  return undefined;
}

function appendToken(target: { final: string; partial: string }, token: Token): { final: string; partial: string } {
  if (token.is_final) return { final: target.final + token.text, partial: target.partial };
  return { final: target.final, partial: target.partial + token.text };
}

function isTranslationToken(token: Token): boolean {
  return token.translation_status === "translation";
}

function isSpokenToken(token: Token): boolean {
  return Boolean(token.text) && token.text !== "<end>" && !isTranslationToken(token);
}

function appendTranslation(row: SonioxXRow, token: Token): void {
  if (token.language && !row.transLang) row.transLang = token.language;
  const next = appendToken({ final: row.transFinal, partial: row.transPartial }, token);
  row.transFinal = next.final;
  row.transPartial = next.partial;
}

/**
 * Soniox RT diarization often omits `speaker` on the first words of a new talker,
 * then labels the rest. Look ahead so those unlabeled words join the new bubble
 * instead of sticking to the previous speaker.
 *
 * A 1-letter A→B→A flicker is noise. A real short reply ("Yes.", "No.", "Okay.")
 * from another speaker stays on that speaker, so it keeps its own bubble.
 */
function effectiveSpokenSpeakers(tokens: Token[]): (string | undefined)[] {
  const n = tokens.length;
  const out: (string | undefined)[] = new Array(n).fill(undefined);
  const orig: number[] = [];
  for (let i = 0; i < n; i++) {
    if (isSpokenToken(tokens[i]!)) orig.push(i);
  }

  const assigned: (string | undefined)[] = orig.map((i) => speakerId(tokens[i]!));

  const labeledAt = (k: number): string | undefined => {
    const lang = spokenLang(tokens[orig[k]!]!);
    for (let j = k; j < orig.length; j++) {
      const token = tokens[orig[j]!]!;
      const nextLang = spokenLang(token);
      if (lang && nextLang && lang !== nextLang) break;
      const sp = speakerId(token);
      if (sp) return sp;
    }
    return undefined;
  };
  const labeledBefore = (k: number): string | undefined => {
    const lang = spokenLang(tokens[orig[k]!]!);
    for (let j = k; j >= 0; j--) {
      const token = tokens[orig[j]!]!;
      const prevLang = spokenLang(token);
      if (lang && prevLang && lang !== prevLang) break;
      const sp = speakerId(token);
      if (sp) return sp;
    }
    return undefined;
  };

  for (let k = 0; k < orig.length; k++) {
    if (assigned[k]) continue;
    const prev = k > 0 ? labeledBefore(k - 1) : undefined;
    const next = k + 1 < orig.length ? labeledAt(k + 1) : undefined;
    if (prev && next && prev !== next) assigned[k] = next;
    else if (prev && next) assigned[k] = prev;
    else assigned[k] = next ?? prev;
  }

  for (let pass = 0; pass < 3; pass++) {
    let changed = false;
    for (let k = 1; k < assigned.length - 1; k++) {
      const sp = assigned[k];
      const prev = assigned[k - 1];
      const next = assigned[k + 1];
      if (!sp || !prev || !next) continue;
      if (sp === prev || prev !== next) continue;
      const letters = (tokens[orig[k]!]!.text ?? "").replace(/\s/g, "").length;
      if (letters <= 1) {
        assigned[k] = prev;
        changed = true;
      }
    }

    if (!changed) break;
  }

  for (let k = 0; k < orig.length; k++) {
    out[orig[k]!] = assigned[k];
  }
  return out;
}

/**
 * Trial · Soniox X only.
 *
 * Soniox two-way tokens arrive in one stream: originals first, translations after
 * in the same sequence (they do not have timestamps).
 * https://soniox.com/docs/stt/rt/real-time-translation
 *
 * Official two-way stream: originals, then translations, then `<end>` when
 * endpoint detection finalizes. `<end>` is skipped — a short pause while spelling
 * a name or a phone number must not chop the same speaker into tiny bubbles.
 * https://github.com/soniox/soniox_examples/tree/master/speech_to_text
 *
 * A new bubble opens for:
 * - a new speaker (real diarization turn)
 * - the same speaker after a 10s pause
 * - any speech after a closed row (see `LiveTranscript.closeLastRow`). The same
 *   person going on is marked `continues`, and `joinContinuedRows` shows one bubble.
 * - the spoken language switching. Phone and tab audio often gives both people
 *   one speaker id, so language is the reliable sign that the other one talks.
 *   A few borrowed words inside a sentence ("WhatsApp") stay in that bubble.
 * https://docs.soniox.com/stt/concepts/speaker-diarization
 * https://docs.soniox.com/stt/concepts/language-identification
 *
 * A short word that just repeated ("10", "okay", or the same word glued
 * on again) does not open another bubble and does not keep stacking.
 *
 * Translation tokens trail their originals, so each one goes to the latest row
 * spoken in the other language, not blindly to the newest row.
 */
function rowHasVisibleText(row: SonioxXRow): boolean {
  return Boolean(row.origFinal || row.origPartial || row.transFinal || row.transPartial);
}

function rowHasOriginal(row: SonioxXRow): boolean {
  return Boolean(row.origFinal || row.origPartial);
}

/** Spoken language of an original token; undefined when it carries no letters. */
function spokenLang(token: Token): string | undefined {
  if (!/\p{L}/u.test(token.text ?? "")) return undefined;
  return langBase(token.language) || undefined;
}

/**
 * Soniox translation tokens carry `source_language` (the spoken language),
 * separate from `language` (the language of this token's text).
 * https://soniox.com/docs/translation/stt-translation
 */
function sourceLang(token: Token): string | undefined {
  const raw = (token as Token & { source_language?: string }).source_language;
  return langBase(raw) || undefined;
}

/**
 * True when `next` is a subword piece of the current word.
 * Soniox puts a leading space on a new word (" ever") and none on a
 * continuation ("ing", "ك"). Only a short piece counts, so "Hi"+"Bye"
 * still opens a new speaker row.
 * https://soniox.com/docs/translation/stt-translation
 */
function continuesWord(previous: string, next: string): boolean {
  if (!previous || !next) return false;
  if (/[\s\p{P}]$/u.test(previous)) return false;
  if (/^[\s\p{P}]/u.test(next)) return false;
  const bare = next.replace(/\s/g, "");
  return bare.length > 0 && bare.length <= 2;
}

/** Longest borrowed phrase that stays inside the other language's sentence. */
const BORROWED_MAX_WORDS = 3;

function endsSentence(text: string): boolean {
  return /[.!?؟。！？…]["”’)]*\s*$/u.test(text);
}

type LanguageRun = { text: string; words: number; end: number; nextLang?: string; next?: number };

/** The words from `start` on that are spoken in one language without a break. */
function languageRun(tokens: readonly Token[], start: number, lang: string): LanguageRun {
  let text = "";
  let end = start;
  let nextLang: string | undefined;
  let next: number | undefined;
  const speaker = speakerId(tokens[start]!);
  let lastMs = tokenAudioMs(tokens[start]!);
  for (let i = start; i < tokens.length; i++) {
    const token = tokens[i]!;
    if (token.text === "<end>") break;
    if (!isSpokenToken(token)) continue;
    const ms = tokenAudioMs(token);
    if (ms != null && lastMs != null && ms - lastMs >= SAME_SPEAKER_PAUSE_MS) break;
    const other = speakerId(token);
    if (speaker && other && other !== speaker) break;
    const tokenLang = spokenLang(token);
    if (tokenLang && tokenLang !== lang && !continuesWord(text, token.text)) {
      nextLang = tokenLang;
      next = i;
      break;
    }
    text += token.text;
    end = i;
    lastMs = ms ?? lastMs;
  }
  const words = stripSpokenFillers(text, [lang]).split(/\s+/u).filter((word) => /\p{L}/u.test(word)).length;
  return { text, words, end, nextLang, next };
}

/** Main language of a sentence that starts with a short run: the one with more words. */
function sentenceLanguage(tokens: readonly Token[], lang: string, first: LanguageRun): string {
  const words = new Map<string, number>([[lang, first.words]]);
  let run = first;
  while (run.next != null && run.nextLang && !endsSentence(run.text)) {
    const nextLang = run.nextLang;
    run = languageRun(tokens, run.next, nextLang);
    words.set(nextLang, (words.get(nextLang) ?? 0) + run.words);
  }
  let best = lang;
  for (const [code, count] of words) if (count > words.get(best)!) best = code;
  return best;
}

/** True when the other language really takes over, not a borrowed word or an "uh". */
function languageTakesOver(
  run: LanguageRun,
  before: { lang: string; text: string; ended?: boolean },
  live: boolean,
): boolean {
  if (run.words === 0) return false;
  if (live && run.words < 2) {
    // One live word of two look-alike languages (English, Spanish) is still a guess.
    const latin = /\p{Script=Latin}/u;
    if (latin.test(run.text) === latin.test(before.text)) return false;
  }
  if (run.words > BORROWED_MAX_WORDS) return true;
  if (!before.ended && !endsSentence(before.text)) return false;
  // "Medicaid بتاعي وقف": the borrowed word opens the same person's sentence.
  return !(run.nextLang === before.lang && !/\p{P}\s*$/u.test(run.text));
}

/**
 * Which original row this translation belongs to.
 *
 * Soniox streams originals, then their translations, in order, and tags each
 * translation with `source_language`. Prefer that. A row of only digits often
 * has no letters, so it used to have no `origLang` and the translation fell
 * onto the previous sentence.
 * https://soniox.com/docs/stt/rt/real-time-translation
 */
function rowSpokenLangs(row: SonioxXRow): string[] {
  const langs = [...(row.spokenLangs ?? [])];
  const first = langBase(row.origLang);
  if (first && !langs.includes(first)) langs.unshift(first);
  return langs;
}

function rowHasSpokenLang(row: SonioxXRow, lang: string | undefined): boolean {
  return Boolean(lang) && rowSpokenLangs(row).includes(lang!);
}

function rememberSpokenLang(row: SonioxXRow, token: Token): void {
  const lang = spokenLang(token);
  if (!lang) return;
  if (!row.origLang) row.origLang = token.language;
  const langs = row.spokenLangs ?? [];
  if (!langs.includes(lang)) row.spokenLangs = [...langs, lang];
}

function translationTargetIndex(rows: readonly SonioxXRow[], token: Token): number {
  const source = sourceLang(token);
  const target = langBase(token.language);
  const lastIndex = rows.length - 1;
  const last = rows[lastIndex];
  if (last && rowHasOriginal(last) && source && (rowHasSpokenLang(last, source) || last.fillerLang === source)) {
    // The last bubble only borrowed a word of this language. If the bubble really
    // spoken in it is still waiting for its translation, this is that translation.
    if (last.turnLang && last.turnLang !== source) {
      for (let i = lastIndex - 1; i >= 0; i--) {
        if (rows[i]!.turnLang !== source) continue;
        if (!rows[i]!.transFinal && !rows[i]!.transPartial) return i;
        break;
      }
    }
    return lastIndex;
  }
  if (last && rowHasOriginal(last) && !last.transFinal && !last.transPartial) {
    const orig = langBase(last.origLang);
    if (!orig || (source && orig === source) || (target && orig !== target)) {
      return lastIndex;
    }
  }
  if (source) {
    for (let i = lastIndex; i >= 0; i--) {
      if (rowHasSpokenLang(rows[i]!, source) && rowHasOriginal(rows[i]!)) return i;
    }
  }
  if (target) {
    for (let i = lastIndex; i >= 0; i--) {
      const row = rows[i]!;
      if (rowHasOriginal(row) && !rowHasSpokenLang(row, target)) return i;
    }
  }
  return lastIndex;
}

/**
 * Quiet audio makes Soniox lock onto one short word ("10", "okay", …) and
 * finalize it again and again. Speaker or language flicker then opens a new
 * bubble for every copy. Keep the first short utterance; drop the copies
 * until the words actually change.
 */
const SHORT_LOOP_MAX_WORDS = 2;
const SHORT_LOOP_MAX_CHARS = 24;

function unitKey(unit: string): string {
  return unit.replace(/[\p{P}\p{S}\p{M}]+/gu, "").toLowerCase();
}

/** Quiet-audio loop words. A real "yes, yes" stays; a wall of them does not. */
const ACK_KEYS = new Set([
  "yes", "yeah", "yep", "yup", "ya",
  "ok", "okay", "okey",
  "no", "nope", "nah", "لا",
  "mhm", "uh", "um", "ah", "oh", "hmm", "mm", "aha",
  "نعم", "أجل", "ايوه", "ايوة", "حاضر", "حاضرة", "حسنا", "تمام", "اوكي",
]);

function isAck(key: string): boolean {
  if (ACK_KEYS.has(key)) return true;
  return /^(h+m+|u+h+|u+m+|m+|a+h+|o+h+)$/.test(key);
}

/** 4+ identical acks or numbers, or 6+ of any word, is a stuck loop — keep one. */
function shouldCollapseRun(key: string, run: number): boolean {
  if (!key || key.length > SHORT_LOOP_MAX_CHARS) return false;
  if (run >= 6) return true;
  if (run >= 4 && (isAck(key) || /^\p{N}+$/u.test(key))) return true;
  return false;
}

function loopKey(text: string): string | null {
  const words = text.trim().split(/[\s\p{P}\p{S}]+/u).filter(Boolean);
  if (words.length === 0 || words.length > SHORT_LOOP_MAX_WORDS) return null;
  const key = words.join("").toLowerCase();
  if (!key || key.length > SHORT_LOOP_MAX_CHARS) return null;
  if (!/[\p{L}\p{N}]/u.test(key)) return null;
  return key;
}

function collapseWordKey(word: string): string {
  const bare = unitKey(word);
  if (bare === "حسن") return "حسنا";
  return bare;
}

/** Same short answer in English or Arabic. A stuck "No." / "لا." loop uses one key. */
const ACK_LOOP_KEY: Record<string, string> = {
  no: "no",
  nope: "no",
  لا: "no",
  yes: "yes",
  yeah: "yes",
  yep: "yes",
  yup: "yes",
  نعم: "yes",
  أجل: "yes",
  ايوه: "yes",
  ايوة: "yes",
  okay: "ok",
  ok: "ok",
  okey: "ok",
  تمام: "ok",
  اوكي: "ok",
  حسنا: "ok",
  hmm: "hmm",
  mhm: "hmm",
  mm: "hmm",
  uh: "hmm",
  um: "hmm",
  ah: "hmm",
  oh: "hmm",
};

function ackLoopKey(text: string): string | null {
  const words = text.trim().split(/[\s\p{P}\p{S}]+/u).filter(Boolean);
  if (words.length === 0) return null;
  const mapped = words.map((word) => ACK_LOOP_KEY[unitKey(word)] ?? "");
  if (mapped.some((key) => !key)) return null;
  if (mapped.some((key) => key !== mapped[0])) return null;
  return mapped[0] ?? null;
}

/** A short reply or a repeated phrase, which the loop filters count across turns. */
export function isLoopText(text: string): boolean {
  return ackLoopKey(text) != null || repeatedShortPhrase(text) != null;
}

/** Same short loop, including حسن / حسنًا spelling drift in the translation column. */
function repeatLoopKey(text: string): string | null {
  const words = text.trim().split(/[\s\p{P}\p{S}]+/u).filter(Boolean);
  if (words.length === 0 || words.length > SHORT_LOOP_MAX_WORDS) return null;
  const keys = words.map((word) => collapseWordKey(word));
  if (keys.some((key) => !key)) return null;
  if (keys.every((key) => key === "حسنا" || ACK_LOOP_KEY[key] === "ok")) return "ack:ok";
  return loopKey(text);
}

/** One key for every spelling of a short reply the loop filters treat as the same. */
export function shortRepeatKey(text: string): string | null {
  const ack = ackLoopKey(text);
  if (ack === "ok" || ack === "hmm") return "ack:ok";
  return ack ?? repeatLoopKey(text);
}

function phraseWords(text: string): string[] {
  return text
    .trim()
    .split(/[\s\p{P}\p{S}]+/u)
    .filter(Boolean)
    .map((word) => word.toLowerCase());
}

/** Same short phrase said again and again, with or without periods. */
function repeatedShortPhrase(text: string): { key: string; count: number; unitWords: number } | null {
  const words = phraseWords(text);
  if (words.length < 4) return null;
  for (let size = Math.min(SHORT_LOOP_MAX_WORDS, Math.floor(words.length / 4)); size >= 1; size--) {
    if (words.length % size !== 0) continue;
    const count = words.length / size;
    if (count < 4) continue;
    const unit = words.slice(0, size).join(" ");
    const key = repeatLoopKey(unit);
    if (!key) continue;
    let same = true;
    for (let copy = 1; copy < count && same; copy++) {
      const next = words.slice(copy * size, copy * size + size).join(" ");
      if (repeatLoopKey(next) !== key) same = false;
    }
    if (same) return { key, count, unitWords: size };
  }
  return null;
}

function collapseRepeatedShortPhrases(text: string): string {
  const chunks = text.split(/(?<=[.!?؟。！？])/u);
  if (chunks.length >= 4) {
    const kept: string[] = [];
    let collapsed = false;
    let i = 0;
    while (i < chunks.length) {
      const key = repeatLoopKey(chunks[i] ?? "");
      let j = i + 1;
      while (j < chunks.length && key && repeatLoopKey(chunks[j] ?? "") === key) j += 1;
      if (key && j - i >= 4) {
        kept.push(chunks[i]!);
        collapsed = true;
      } else {
        for (let k = i; k < j; k++) kept.push(chunks[k]!);
      }
      i = j;
    }
    if (collapsed) return kept.join("");
  }

  const repeated = repeatedShortPhrase(text);
  if (!repeated) return text;
  const raw = text.trim().split(/\s+/u).filter(Boolean);
  const kept = raw.slice(0, repeated.unitWords).join(" ");
  const lead = text.match(/^\s*/u)?.[0] ?? "";
  const tail = text.match(/\s*$/u)?.[0] ?? "";
  return `${lead}${kept}${tail}`;
}

function spokenOriginalText(tokens: Token[]): string {
  return tokens
    .filter((token) => token.text && token.text !== "<end>" && token.translation_status !== "translation")
    .map((token) => token.text)
    .join("");
}

/**
 * "All right." is two words, so the acknowledgement drop never sees it.
 * Soniox can still finalize that same short phrase again and again.
 * Keep the first two finished copies. Drop later copies until other speech arrives.
 */
function dropRepeatedShortPhraseFinals(tokens: Token[]): Token[] {
  const out: Token[] = [];
  let lastKey: string | null = null;
  let kept = 0;
  let dropping = false;
  let utterance: Token[] = [];

  const finishUtterance = (endToken?: Token) => {
    const text = spokenOriginalText(utterance);
    const key = loopKey(text) ?? repeatedShortPhrase(text)?.key ?? null;
    let dropThis = false;
    if (key && key === lastKey) {
      kept += 1;
      dropThis = kept > 2;
    } else if (text.trim()) {
      lastKey = key;
      kept = key ? 1 : 0;
    }
    dropping = dropThis;
    if (!dropThis) {
      out.push(...utterance);
      if (endToken) out.push(endToken);
    } else if (endToken && closesBubble(endToken)) {
      out.push(endToken);
    }
    utterance = [];
  };

  for (const token of tokens) {
    if (token.text === "<end>") {
      if (dropping && utterance.length === 0 && !closesBubble(token)) continue;
      finishUtterance(token);
      continue;
    }
    utterance.push(token);
  }
  if (utterance.length > 0) finishUtterance();
  return out;
}

/** One finished short translation copy. "حسنًا حسنًا" is two copies, not one phrase. */
function translationCopyKey(text: string): string | null {
  const words = phraseWords(text);
  if (words.length === 1) return repeatLoopKey(text);
  if (words.length !== 2) return null;
  const first = repeatLoopKey(words[0] ?? "");
  const second = repeatLoopKey(words[1] ?? "");
  if (first && first === second) return null;
  return repeatLoopKey(text);
}

/**
 * Originals can stay still while Soniox keeps finalizing the same short
 * translation ("حسنًا", "حسن"). Keep the first two copies, then drop later
 * translation copies until new original speech arrives.
 */
function dropRepeatedTranslationFinals(tokens: Token[]): Token[] {
  const out: Token[] = [];
  let ackKey: string | null = null;
  let ackKept = 0;
  let awaitingTranslation = false;
  let origBuf = "";
  let buf: Token[] = [];

  const flush = (drop: boolean) => {
    if (!drop) out.push(...buf);
    buf = [];
  };

  const closeOriginal = () => {
    if (!origBuf.trim()) return;
    awaitingTranslation = true;
    const key = repeatLoopKey(origBuf);
    const ack = key?.startsWith("ack:") ? key : null;
    if (!ack || ack !== ackKey) {
      ackKey = ack;
      ackKept = 0;
    }
    origBuf = "";
  };

  const decideBuffer = () => {
    const text = buf.map((token) => token.text ?? "").join("");
    const key = translationCopyKey(text);
    if (!key || !key.startsWith("ack:")) {
      flush(false);
      if (text.trim()) {
        awaitingTranslation = false;
        ackKey = null;
        ackKept = 0;
      }
      return;
    }
    let drop = false;
    if (awaitingTranslation) {
      awaitingTranslation = false;
      if (key === ackKey) ackKept += 1;
      else {
        ackKey = key;
        ackKept = 1;
      }
    } else if (key === ackKey) {
      ackKept += 1;
      drop = ackKept > 2;
    } else {
      ackKey = key;
      ackKept = 1;
    }
    flush(drop);
  };

  for (const token of tokens) {
    if (!token.text || token.text === "<end>") {
      if (buf.length > 0) decideBuffer();
      closeOriginal();
      out.push(token);
      continue;
    }
    if (token.translation_status !== "translation") {
      if (buf.length > 0) decideBuffer();
      if (/\p{L}/u.test(token.text)) origBuf += token.text;
      out.push(token);
      continue;
    }
    if (origBuf.trim()) closeOriginal();
    const pending = buf.map((item) => item.text ?? "").join("");
    if (buf.length > 0 && translationCopyKey(pending)) decideBuffer();
    buf.push(token);
    const text = buf.map((item) => item.text ?? "").join("");
    if (translationCopyKey(text)) continue;
    if (phraseWords(text).length > SHORT_LOOP_MAX_WORDS) {
      flush(false);
      awaitingTranslation = false;
      ackKey = null;
      ackKept = 0;
    }
  }
  if (buf.length > 0) decideBuffer();
  return out;
}

/**
 * Drop a stuck acknowledgement loop before it fills the transcript.
 * Two copies stay, so a real second "No." is kept. The third and later
 * copies, including "لا" for "No.", are dropped with their translations
 * until other speech arrives.
 */
export function dropRepeatedAckFinals(tokens: Token[]): Token[] {
  const out: Token[] = [];
  let lastAck: string | null = null;
  let keptAck = 0;
  let dropping = false;
  for (const token of tokens) {
    if (!token.text || token.text === "<end>") {
      if (!dropping || closesBubble(token)) out.push(token);
      continue;
    }
    if (token.translation_status === "translation") {
      if (!dropping) out.push(token);
      continue;
    }
    if (!/\p{L}/u.test(token.text)) {
      if (!dropping) out.push(token);
      continue;
    }
    const key = ackLoopKey(token.text);
    const filler = key === "ok" || key === "hmm";
    const lastFiller = lastAck === "ok" || lastAck === "hmm";
    if (key && lastAck && (key === lastAck || (filler && lastFiller))) {
      keptAck += 1;
      if (keptAck > 2) {
        dropping = true;
        continue;
      }
      dropping = false;
      lastAck = key;
      out.push(token);
      continue;
    }
    dropping = false;
    lastAck = key;
    keptAck = key ? 1 : 0;
    out.push(token);
  }
  return dropRepeatedTranslationFinals(dropRepeatedShortPhraseFinals(out));
}

/**
 * Collapse a stuck run even when it sits inside a real sentence.
 * "Yes. Yes. Yes. Yes. Okay. Perfect." → "Yes. Okay. Perfect."
 * Three "yes" in a row, and "أنا، أنا، أنا", stay.
 * "101010" still collapses below. Two copies ("1010") stay.
 */
function collapseStutter(text: string): string {
  const m = /^(\s*)([\s\S]*?)(\s*)$/u.exec(text);
  if (!m) return text;
  const lead = m[1] ?? "";
  const core = m[2] ?? "";
  const tail = m[3] ?? "";
  if (!core) return text;

  const parts = core.split(/\s+/).filter(Boolean);
  if (parts.length >= 4) {
    const kept: string[] = [];
    let collapsed = false;
    let i = 0;
    while (i < parts.length) {
      const key = collapseWordKey(parts[i] ?? "");
      let j = i + 1;
      while (j < parts.length && key && collapseWordKey(parts[j] ?? "") === key) j += 1;
      if (shouldCollapseRun(key, j - i)) {
        kept.push(parts[i]!);
        collapsed = true;
      } else {
        for (let k = i; k < j; k++) kept.push(parts[k]!);
      }
      i = j;
    }
    if (collapsed) {
      const phrases = collapseRepeatedShortPhrases(`${lead}${kept.join(" ")}${tail}`);
      return phrases;
    }
  }

  // Glued copies ("101010") only. Two copies ("1010") stay, so a real number is kept.
  if (core.length >= 6 && core.length <= 64) {
    const glued = /^(.{2,16}?)\1{2,}$/u.exec(core);
    const unit = glued?.[1] ?? "";
    if (unit && /[\p{L}\p{N}]/u.test(unit)) {
      return collapseRepeatedShortPhrases(`${lead}${unit}${tail}`);
    }
  }

  const phrases = collapseRepeatedShortPhrases(text);
  if (phrases !== text) return phrases;

  return text;
}

/** Display safety net for either column, including a polished translation. */
export function calmSonioxXRepeatedText(text: string): string {
  return collapseStutter(text);
}

function rowOrigText(row: SonioxXRow): string {
  return `${row.origFinal}${row.origPartial}`;
}

function rowTransText(row: SonioxXRow): string {
  return `${row.transFinal}${row.transPartial}`;
}

function calmStutterInRow(row: SonioxXRow): SonioxXRow {
  const origJoined = rowOrigText(row);
  const transJoined = rowTransText(row);
  const orig = collapseStutter(origJoined);
  const trans = collapseStutter(transJoined);
  if (orig === origJoined && trans === transJoined) return row;
  return {
    ...row,
    origFinal: orig === origJoined ? row.origFinal : orig,
    origPartial: orig === origJoined ? row.origPartial : "",
    transFinal: trans === transJoined ? row.transFinal : trans,
    transPartial: trans === transJoined ? row.transPartial : "",
  };
}

/** Clean the whole line, then keep the finished part separate from the live part. */
function splitCleaned(final: string, joined: string, clean: (text: string) => string): [string, string] {
  const all = clean(joined);
  const done = clean(final);
  return all.startsWith(done) ? [done, all.slice(done.length)] : [all, ""];
}

/** Row without uh / um / breaths. Null when the row was nothing else. */
function withoutFillers(row: SonioxXRow): SonioxXRow | null {
  const orig = rowOrigText(row);
  const langs = [row.origLang, ...(row.spokenLangs ?? [])];
  // "Um" arrives as "U" then "m". Hold a lone live "U" back so it does not flash.
  const clean = (text: string) => {
    const stripped = stripSpokenFillers(text, langs);
    return row.origPartial && text === orig ? stripped.replace(/(^|\s)[Uu]$/u, "$1") : stripped;
  };
  const cleaned = clean(orig);
  if (cleaned === orig) return row;
  const cleanTrans = (text: string) => stripTranslatedFillers(cleaned, text, row.transLang);
  const trans = rowTransText(row);
  if (!hasWords(cleaned)) {
    // Its translation is a filler too, in whatever way that language writes one.
    // Anything longer is real text, so keep the row rather than lose words.
    const rest = cleanTrans(trans).replace(/[^\p{L}\p{N}\s]/gu, "").trim();
    return rest.length > 8 || rest.split(/\s+/u).length > 2 ? row : null;
  }
  const [origFinal, origPartial] = splitCleaned(row.origFinal, orig, clean);
  const [transFinal, transPartial] = splitCleaned(row.transFinal, trans, cleanTrans);
  return { ...row, origFinal, origPartial, transFinal, transPartial };
}

function calmRepeatedShortRows(rows: SonioxXRow[]): SonioxXRow[] {
  const out: SonioxXRow[] = [];
  let lastKey: string | null = null;
  for (const raw of rows) {
    const row = withoutFillers(raw);
    if (!row) {
      // Someone made a sound in between, so the next "Okay." is a new answer.
      lastKey = null;
      continue;
    }
    const calmed = calmStutterInRow(row);
    const orig = rowOrigText(calmed);
    const key = loopKey(orig);
    if (key && key === lastKey) {
      const prev = out[out.length - 1];
      const prevTrans = prev ? rowTransText(prev).trim() : "";
      const nextTrans = rowTransText(calmed).trim();
      if (prev && !prevTrans && nextTrans) {
        out[out.length - 1] = {
          ...prev,
          transFinal: calmed.transFinal,
          transPartial: calmed.transPartial,
          transLang: prev.transLang || calmed.transLang,
        };
      }
      continue;
    }
    if (orig.trim()) lastKey = key;
    out.push(calmed);
  }
  return out;
}

function shouldOpenNewRow(current: SonioxXRow, nextOrigMs?: number): boolean {
  // Live speaker tags are provisional. Soniox docs: real-time diarization can
  // briefly switch the speaker, then settle as more audio arrives.
  // https://docs.soniox.com/stt/concepts/speaker-diarization
  // Opening a new bubble on that flip moves the current word or letter off
  // the line, then the next partial puts it back.
  return Boolean(
    typeof nextOrigMs === "number" &&
      typeof current.lastOrigMs === "number" &&
      nextOrigMs - current.lastOrigMs >= SAME_SPEAKER_PAUSE_MS,
  );
}

function mergeLiveRow(base: SonioxXRow, live: SonioxXRow): SonioxXRow {
  return {
    ...base,
    origPartial: `${base.origPartial}${live.origFinal}${live.origPartial}`,
    transPartial: `${base.transPartial}${live.transFinal}${live.transPartial}`,
    origLang: base.origLang || live.origLang,
    spokenLangs: [...new Set([...(base.spokenLangs ?? []), ...(live.spokenLangs ?? [])])],
    transLang: base.transLang || live.transLang,
    speaker: base.speaker || live.speaker,
    lastOrigMs: live.lastOrigMs ?? base.lastOrigMs,
  };
}

function joinText(before: string, after: string): string {
  return before && after && !/\s$/u.test(before) && !/^\s/u.test(after) ? ` ${after}` : after;
}

/** Words people say while someone else talks. "No" is never one of them: it is an answer. */
const NOD_WORDS = new Set([
  "yes", "yeah", "yep", "yup", "ok", "okay", "okey", "mhm", "mm", "hmm", "hm", "aha", "uh", "huh", "oh", "ah",
  "نعم", "اجل", "ايوه", "ايوة", "ايوا", "اوكي", "اوك", "تمام", "طيب", "حسنا", "مم", "ممم", "هم", "اه", "اها",
]);

function isNod(text: string): boolean {
  const words = phraseWords(text).map((word) => unitKey(word).replace(/[أإآ]/gu, "ا"));
  return words.length > 0 && words.length <= 4 && words.every((word) => NOD_WORDS.has(word));
}

/**
 * A nod during someone's story stays in that bubble. After a question, or in the other
 * language, it can be the answer, so it keeps a bubble of its own. Judged by finished
 * words: the next live words are held on this row until their speaker is known.
 */
function isNodDuring(base: SonioxXRow, row: SonioxXRow): boolean {
  const said = rowOrigText(base);
  if (!isNod(row.origFinal || row.origPartial)) return false;
  if (phraseWords(said).length < 3 || isNod(said) || /[?؟]["”’)]*\s*$/u.test(said)) return false;
  return sameLanguage(base, row) && !pausedBetween(base, row);
}

function sameLanguage(a: SonioxXRow, b: SonioxXRow): boolean {
  return langBase(a.turnLang ?? a.origLang) === langBase(b.turnLang ?? b.origLang);
}

function pausedBetween(a: SonioxXRow, b: SonioxXRow): boolean {
  return a.lastOrigMs != null && b.firstOrigMs != null && b.firstOrigMs - a.lastOrigMs >= SAME_SPEAKER_PAUSE_MS;
}

function joinRows(base: SonioxXRow, row: SonioxXRow): SonioxXRow {
  const orig = rowOrigText(base);
  const trans = rowTransText(base);
  return {
    ...base,
    origFinal: orig + joinText(orig, row.origFinal),
    origPartial: row.origFinal ? row.origPartial : joinText(orig, row.origPartial),
    transFinal: trans + joinText(trans, row.transFinal),
    transPartial: row.transFinal ? row.transPartial : joinText(trans, row.transPartial),
    speaker: base.speaker || row.speaker,
    origLang: base.origLang || row.origLang,
    transLang: base.transLang || row.transLang,
    spokenLangs: [...new Set([...(base.spokenLangs ?? []), ...(row.spokenLangs ?? [])])],
    lastOrigMs: row.lastOrigMs ?? base.lastOrigMs,
    ended: row.ended,
    closed: row.closed,
  };
}

function rowWithoutStrayYes(row: SonioxXRow): SonioxXRow {
  const before = { orig: rowOrigText(row), trans: rowTransText(row) };
  const after = withoutStrayYes(before);
  if (after.orig === before.orig) return row;
  const split = (final: string, all: string): [string, string] =>
    all.startsWith(final) ? [final, all.slice(final.length)] : [all, ""];
  const [origFinal, origPartial] = split(row.origFinal, after.orig);
  const [transFinal, transPartial] = split(row.transFinal, after.trans);
  return { ...row, origFinal, origPartial, transFinal, transPartial };
}

/**
 * One bubble on the page for one person who keeps talking. Each part keeps its own
 * finished translation, so new words never undo the better text above them. A short
 * "yes" from someone else in the middle does not cut the story in two.
 *
 * A lone "نعم." after an Arabic statement is often not real (see `stray-yes.ts`).
 * Under another speaker id it waits, so it never flashes: if the story goes on it is
 * left out, and if anyone else speaks next it was a reply and is written.
 */
export function joinContinuedRows(rows: readonly SonioxXRow[]): SonioxXRow[] {
  const out: SonioxXRow[] = [];
  let base: SonioxXRow | undefined;
  let waiting: SonioxXRow[] = [];
  let lastId: string | undefined;
  let afterNod = false;
  for (const row of rows) {
    const carriesOn = Boolean(row.continues) && row.continues === lastId;
    const nod = Boolean(base) && !carriesOn && isNodDuring(base!, row);
    const resumes =
      Boolean(base) && afterNod && (!row.speaker || row.speaker === base!.speaker) && sameLanguage(base!, row) && !pausedBetween(base!, row);
    afterNod = nod;
    lastId = row.id;
    if (base && nod && isLoneArabicYes(rowOrigText(row)) && isArabicStatement(rowOrigText(base))) {
      waiting.push(row);
      continue;
    }
    if (base && (carriesOn || nod || resumes)) {
      waiting = [];
      base = joinRows(base, row);
      continue;
    }
    if (base) out.push(waiting.reduce(joinRows, rowWithoutStrayYes(base)));
    waiting = [];
    base = row;
  }
  if (base) out.push(rowWithoutStrayYes(base));
  return out;
}

function isOnlyTranslatedFiller(row: SonioxXRow): boolean {
  const text = rowTransText(row);
  return hasWords(text) && !hasWords(stripTranslatedFillers("", text, row.transLang));
}

/**
 * Attach the current non-final hypothesis onto already-built final rows so
 * dense tab-audio partials do not rebuild the committed transcript.
 */
export function attachNonFinalRows(finalized: SonioxXRow[], nonFinalTokens: Token[]): SonioxXRow[] {
  // Committed rows are already calmed by rowsFromSonioxTokens. Going over the whole
  // call again on every live word is what made long sessions fall behind.
  const committed = finalized;
  if (nonFinalTokens.length === 0) return committed;
  const before = finalized[finalized.length - 1];
  let live = rowsFromSonioxTokens(nonFinalTokens, { provisional: true, after: before })
    .filter(rowHasVisibleText)
    // The live translation of a removed "um" must not land on someone else's line.
    .filter((row) => rowHasOriginal(row) || !isOnlyTranslatedFiller(row));
  const carriesOn = Boolean(before?.closed);
  if (live.length === 0) return committed;
  const out = committed.slice();
  // A live translation with no original belongs to an already-final original.
  const lead = live[0]!;
  if (!rowHasOriginal(lead) && out.length > 0) {
    const idx = translationTargetIndex(out, { text: "", language: lead.transLang, translation_status: "translation" } as Token);
    out[idx] = mergeLiveRow(out[idx]!, lead);
    live = live.slice(1);
  }
  if (live.length === 0) return withStableLiveRowIds(committed, out);
  if (out.length === 0) return withStableLiveRowIds(committed, live);
  const last = out[out.length - 1]!;
  const firstLive = live[0]!;
  const languageSwitched = Boolean(last.turnLang && firstLive.turnLang && last.turnLang !== firstLive.turnLang);
  if (languageSwitched || shouldOpenNewRow(last, firstLive.lastOrigMs)) {
    return withStableLiveRowIds(committed, [...out, ...live]);
  }
  if (carriesOn) {
    return withStableLiveRowIds(committed, [...out, { ...firstLive, continues: last.id }, ...live.slice(1)]);
  }
  return withStableLiveRowIds(committed, [...out.slice(0, -1), mergeLiveRow(last, firstLive), ...live.slice(1)]);
}

/**
 * Live rows are rebuilt from the current partial tokens, so their ids restart
 * at sx-1. React keys the transcript by row id. A live word then reuses the
 * first committed row, flashes onto that line, and disappears.
 * Live ids stay live-1, live-2 while the speaker is still talking.
 */
function withStableLiveRowIds(finalized: SonioxXRow[], rows: SonioxXRow[]): SonioxXRow[] {
  const committedIds = new Set(finalized.map((row) => row.id));
  const seen = new Set<string>();
  let liveSeq = 0;
  return rows.map((row) => {
    if (committedIds.has(row.id) && !seen.has(row.id)) {
      seen.add(row.id);
      return row;
    }
    liveSeq += 1;
    const id = `live-${liveSeq}`;
    seen.add(id);
    return { ...row, id };
  });
}

export function rowsFromSonioxTokens(
  tokens: Token[],
  /** `counter` continues row ids from an earlier part of the same call. */
  opts?: {
    provisional?: boolean;
    counter?: { seq: number };
    /** The bubble these live words come after. */
    after?: SonioxXRow;
    /** The closed row before these tokens, so the same person going on stays linked. */
    resume?: SonioxXRow;
  },
): SonioxXRow[] {
  const resume = opts?.resume ? { ...opts.resume } : null;
  const rows: SonioxXRow[] = resume ? [resume] : [];
  let current: SonioxXRow | null = resume;
  const counter = opts?.counter ?? { seq: 0 };
  const speakers = effectiveSpokenSpeakers(tokens);
  const provisional = opts?.provisional === true;
  /** Words up to this index were already judged as one run. */
  let runEnd = -1;
  let runCounts = true;

  const openRow = (speaker?: string): SonioxXRow => {
    counter.seq += 1;
    current = emptyRow(`sx-${counter.seq}`, speaker);
    rows.push(current);
    return current;
  };

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!;
    if (!token.text) continue;
    if (token.text === "<end>") {
      const open = current as SonioxXRow | null;
      if (open && rowHasOriginal(open)) {
        open.ended = true;
        if (closesBubble(token)) open.closed = true;
      }
      continue;
    }

    if (!isTranslationToken(token)) {
      const speaker = speakers[i];
      const speakerChanged = Boolean(current && speaker && current.speaker && speaker !== current.speaker);
      const ms = tokenAudioMs(token);
      const longPause = Boolean(
        current &&
          typeof ms === "number" &&
          typeof current.lastOrigMs === "number" &&
          ms - current.lastOrigMs >= SAME_SPEAKER_PAUSE_MS,
      );

      const lang = spokenLang(token);
      const midWord = Boolean(
        current && continuesWord(`${current.origFinal}${current.origPartial}`, token.text),
      );
      // Subword pieces ("H"+"ello", "البن"+"ك") must stay one word even if LID
      // flips language on the last letter. Soniox tokens are subwords:
      // https://soniox.com/docs/translation/stt-translation
      const translationOnly = Boolean(current && !rowHasOriginal(current) && rowHasVisibleText(current));
      // Non-final tokens can carry a temporary speaker tag. Splitting them
      // opens a second live bubble for one frame, then the word jumps back.
      const newBubble = !current || (!midWord && speakerChanged && !provisional) || longPause || translationOnly;
      const closed: SonioxXRow | null = !newBubble && current?.closed ? current : null;
      const opensRow = newBubble;
      const before = opensRow ? (rows.length === 0 ? opts?.after : undefined) : current!;
      const beforeText = before ? rowOrigText(before) : "";
      let turnLang = before?.turnLang;
      let languageSwitched = false;
      if (lang && i > runEnd && !midWord && !(before && continuesWord(beforeText, token.text))) {
        if (lang === turnLang) {
          runCounts = true;
        } else {
          const run = languageRun(tokens, i, lang);
          runEnd = run.end;
          runCounts = run.words > 0;
          if (turnLang) {
            languageSwitched = languageTakesOver(run, { lang: turnLang, text: beforeText, ended: before?.ended }, provisional);
            if (languageSwitched) turnLang = lang;
          } else if (runCounts) {
            const maybeBorrowed = run.words <= BORROWED_MAX_WORDS && !/\p{P}\s*$/u.test(run.text);
            turnLang = maybeBorrowed ? sentenceLanguage(tokens, lang, run) : lang;
          }
        }
      }
      if (!current || opensRow || languageSwitched || closed) {
        current = openRow(speaker ?? closed?.speaker);
        if (closed && !languageSwitched) current.continues = closed.id;
      } else if (!current.speaker && speaker) {
        current.speaker = speaker;
      }
      if (turnLang && current.turnLang !== turnLang) {
        current.turnLang = turnLang;
        current.origLang = turnLang;
      }
      current.ended = false;
      if (runCounts || i > runEnd) rememberSpokenLang(current, token);
      else if (lang) current.fillerLang = lang;
      if (!current.origLang && token.language && (lang || !/\p{L}/u.test(token.text))) {
        current.origLang = token.language;
      }
      if (typeof ms === "number") {
        current.firstOrigMs ??= token.start_ms ?? ms;
        current.lastOrigMs = ms;
      }
      const next = appendToken(
        { final: current.origFinal, partial: current.origPartial },
        token,
      );
      current.origFinal = next.final;
      current.origPartial = next.partial;
      continue;
    }

    if (rows.length === 0) {
      current = openRow(undefined);
      appendTranslation(current, token);
      continue;
    }
    appendTranslation(rows[translationTargetIndex(rows, token)]!, token);
  }

  return calmRepeatedShortRows(
    rows.filter(
      (row) =>
        row !== resume &&
        (row.origFinal ||
        row.origPartial ||
        row.transFinal ||
        row.transPartial),
    ),
  );
}

export const ROW_STRIPE_COLOR_CLASSES = [
  "bg-blue-500",
  "bg-amber-400",
  "bg-emerald-500",
  "bg-violet-500",
  "bg-rose-500",
] as const;

export const RTL_LANGS = new Set(["ar", "he", "fa", "ur", "yi", "dv", "ku", "ps", "ug", "sd"]);

export function langDir(langCode: string | undefined): "rtl" | "ltr" {
  const base = (langCode ?? "").split("-")[0]?.toLowerCase() ?? "";
  return RTL_LANGS.has(base) ? "rtl" : "ltr";
}

export function snapshotLinesFromSonioxXRows(rows: SonioxXRow[]): {
  transcriptLines: string[];
  translationLines: string[];
} {
  const transcriptLines = rows.map((r) => `${r.origFinal}${r.origPartial}`);
  const translationLines = rows.map((r) =>
    applyFaithfulMeaningFixes(`${r.origFinal}${r.origPartial}`, `${r.transFinal}${r.transPartial}`),
  );
  while (translationLines.length < transcriptLines.length) translationLines.push("");
  while (transcriptLines.length < translationLines.length) transcriptLines.push("");
  return { transcriptLines, translationLines };
}

/**
 * Stripe key: Soniox speaker id plus the spoken language on that token.
 * Phone audio often keeps one speaker id across both talkers, so language
 * has to participate. Two speaker ids in the same language stay separate.
 * https://docs.soniox.com/stt/concepts/speaker-diarization
 * https://docs.soniox.com/stt/concepts/language-identification
 */
export function stripeSlotKey(speaker: string | undefined, origLang?: string | undefined): string {
  const sp = (speaker ?? "").trim() || "unknown";
  const lang = langBase(origLang) || "und";
  return `${sp}:${lang}`;
}

/**
 * Stable palette slot per first-seen speaker in this transcript.
 * Falls back to row index when speaker is missing.
 */
export function stripeClassForSpeaker(
  speaker: string | undefined,
  index: number,
  origLang?: string,
  slotByKey?: Map<string, number>,
): string {
  const key = stripeSlotKey(speaker, origLang);
  if (slotByKey) {
    if (!slotByKey.has(key)) {
      slotByKey.set(key, slotByKey.size);
    }
    const slot = slotByKey.get(key)!;
    return ROW_STRIPE_COLOR_CLASSES[slot % ROW_STRIPE_COLOR_CLASSES.length]!;
  }
  if (speaker) {
    const n = Number.parseInt(speaker, 10);
    if (Number.isFinite(n) && n > 0) {
      return ROW_STRIPE_COLOR_CLASSES[(n - 1) % ROW_STRIPE_COLOR_CLASSES.length]!;
    }
  }
  return ROW_STRIPE_COLOR_CLASSES[index % ROW_STRIPE_COLOR_CLASSES.length]!;
}

/** Build stripe classes for a full row list (one pass, stable slots). */
export function stripeClassesForRows(rows: readonly SonioxXRow[]): string[] {
  const slotByKey = new Map<string, number>();
  return rows.map((row, index) =>
    stripeClassForSpeaker(row.speaker, index, row.origLang, slotByKey),
  );
}

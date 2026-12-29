import type { Token } from "@soniox/speech-to-text-web";
import { applyFaithfulMeaningFixes } from "./meaning-locks";

/** Same speaker, 10s audio gap → new bubble. */
const SAME_SPEAKER_PAUSE_MS = 10000;

export type SonioxXRow = {
  id: string;
  speaker?: string;
  origLang?: string;
  transLang?: string;
  origFinal: string;
  origPartial: string;
  transFinal: string;
  transPartial: string;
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
  return normalizeSpeaker(token.speaker);
}

function normalizeSpeaker(speaker: string | number | undefined): string | undefined {
  if (speaker == null || speaker === "") return undefined;
  const trimmed = String(speaker).trim();
  return trimmed || undefined;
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
    for (let j = k; j < orig.length; j++) {
      const sp = speakerId(tokens[orig[j]!]!);
      if (sp) return sp;
    }
    return undefined;
  };
  const labeledBefore = (k: number): string | undefined => {
    for (let j = k; j >= 0; j--) {
      const sp = speakerId(tokens[orig[j]!]!);
      if (sp) return sp;
    }
    return undefined;
  };

  const langAt = (k: number): string | undefined => spokenLang(tokens[orig[k]!]!);
  const labeledLangBefore = (k: number): string | undefined => {
    for (let j = k; j >= 0; j--) {
      if (speakerId(tokens[orig[j]!]!)) return langAt(j);
    }
    return undefined;
  };
  const labeledLangAfter = (k: number): string | undefined => {
    for (let j = k; j < orig.length; j++) {
      if (speakerId(tokens[orig[j]!]!)) return langAt(j);
    }
    return undefined;
  };

  for (let k = 0; k < orig.length; k++) {
    if (assigned[k]) continue;
    const prev = k > 0 ? labeledBefore(k - 1) : undefined;
    const next = k + 1 < orig.length ? labeledAt(k + 1) : undefined;
    const lang = langAt(k);
    const prevLang = k > 0 ? labeledLangBefore(k - 1) : undefined;
    const nextLang = k + 1 < orig.length ? labeledLangAfter(k + 1) : undefined;
    const sameAsPrev = !lang || !prevLang || lang === prevLang;
    const sameAsNext = !lang || !nextLang || lang === nextLang;
    // Unlabeled words join the next speaker only in that speaker's language.
    // An Arabic turn must not take the English speaker's color.
    if (prev && next && prev !== next && sameAsNext) assigned[k] = next;
    else if (prev && next && sameAsPrev) assigned[k] = prev;
    else if (next && sameAsNext) assigned[k] = next;
    else if (prev && sameAsPrev) assigned[k] = prev;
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
 * - a spoken-language change (Soniox LID tags every token:
 *   https://soniox.com/docs/stt/concepts/language-identification). Phone audio
 *   often gives both talkers one speaker id, so language is the reliable turn signal.
 *   Tokens without letters (digits, punctuation) never switch the language.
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

/** Same word glued across tokens, including a longer piece such as "ere". */
function gluedLetters(previous: string, next: string): boolean {
  if (!previous || !next) return false;
  if (/[\s\p{P}]$/u.test(previous)) return false;
  if (/^[\s\p{P}]/u.test(next)) return false;
  return /\p{L}|\p{N}/u.test(next);
}

function letterScript(text: string): string | undefined {
  if (/\p{Script=Arabic}/u.test(text)) return "arab";
  if (/\p{Script=Latin}/u.test(text)) return "latn";
  if (/\p{Script=Cyrillic}/u.test(text)) return "cyrl";
  if (/\p{Script=Han}/u.test(text)) return "han";
  if (/\p{L}/u.test(text)) return "other";
  return undefined;
}

/**
 * Live language tags flip on a letter or a short word. A real other-language
 * turn uses another script, a longer phrase, or starts after the last line ended.
 */
function realLiveLanguageTurn(current: SonioxXRow, nextText: string): boolean {
  const previous = `${current.origFinal}${current.origPartial}`;
  const prevScript = letterScript(previous);
  const nextScript = letterScript(nextText);
  if (prevScript && nextScript && prevScript !== nextScript) return true;
  const words = nextText.trim().split(/\s+/u).filter(Boolean);
  if (words.length >= 2) return true;
  if (/[.!?؟。…]["']?$/u.test(previous.trim()) && words.length >= 1) return true;
  return false;
}

function languageChanged(rowLang: string | undefined, nextLang: string | undefined): boolean {
  return Boolean(rowLang && nextLang && langBase(rowLang) !== langBase(nextLang));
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
function rowHasTranslation(row: SonioxXRow): boolean {
  return Boolean(row.transFinal || row.transPartial);
}

/** A new turn, not a same-breath language split such as WhatsApp inside Arabic. */
function openedAsNewTurn(earlier: SonioxXRow, later: SonioxXRow): boolean {
  if (earlier.speaker && later.speaker && earlier.speaker !== later.speaker) return true;
  return (
    typeof earlier.lastOrigMs === "number" &&
    typeof later.lastOrigMs === "number" &&
    later.lastOrigMs - earlier.lastOrigMs >= SAME_SPEAKER_PAUSE_MS
  );
}

function translationTargetIndex(rows: readonly SonioxXRow[], token: Token): number {
  const source = sourceLang(token);
  const target = langBase(token.language);
  const lastIndex = rows.length - 1;
  const last = rows[lastIndex];

  // A late translation belongs to the earlier line that is still waiting,
  // when the newest line is a new turn. A language split inside one sentence
  // still keeps the translation on the last fragment.
  let waiting = -1;
  if (source) {
    waiting = rows.findIndex(
      (row) => langBase(row.origLang) === source && rowHasOriginal(row) && !rowHasTranslation(row),
    );
  } else if (target) {
    waiting = rows.findIndex((row) => {
      const orig = langBase(row.origLang);
      return rowHasOriginal(row) && !rowHasTranslation(row) && Boolean(orig) && orig !== target;
    });
  }
  if (
    waiting >= 0 &&
    waiting < lastIndex &&
    last &&
    rowHasOriginal(last) &&
    !rowHasTranslation(last) &&
    openedAsNewTurn(rows[waiting]!, last)
  ) {
    return waiting;
  }

  if (last && rowHasOriginal(last) && !rowHasTranslation(last)) {
    const orig = langBase(last.origLang);
    if (!orig || (source && orig === source) || (target && orig !== target)) {
      return lastIndex;
    }
  }
  if (source) {
    for (let i = lastIndex; i >= 0; i--) {
      if (langBase(rows[i]!.origLang) === source && rowHasOriginal(rows[i]!)) return i;
    }
  }
  if (target) {
    for (let i = lastIndex; i >= 0; i--) {
      const orig = langBase(rows[i]!.origLang);
      if (orig && orig !== target) return i;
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

/**
 * Repeat detection only. "حسن" and "حسنًا" are the same stuck Okay loop,
 * even though a single "حسن" is not treated as an acknowledgement.
 */
function collapseWordKey(word: string): string {
  const bare = unitKey(word);
  if (bare === "حسن") return "حسنا";
  return bare;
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
};

function ackLoopKey(text: string): string | null {
  const words = text.trim().split(/[\s\p{P}\p{S}]+/u).filter(Boolean);
  if (words.length === 0) return null;
  const mapped = words.map((word) => ACK_LOOP_KEY[unitKey(word)] ?? "");
  if (mapped.some((key) => !key)) return null;
  if (mapped.some((key) => key !== mapped[0])) return null;
  return mapped[0] ?? null;
}

function loopKey(text: string): string | null {
  const ack = ackLoopKey(text);
  if (ack) return `ack:${ack}`;
  const words = text.trim().split(/[\s\p{P}\p{S}]+/u).filter(Boolean);
  if (words.length === 0 || words.length > SHORT_LOOP_MAX_WORDS) return null;
  const key = words.join("").toLowerCase();
  if (!key || key.length > SHORT_LOOP_MAX_CHARS) return null;
  if (!/[\p{L}\p{N}]/u.test(key)) return null;
  return key;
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
      if (!dropping) out.push(token);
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
    if (key && key === lastAck) {
      keptAck += 1;
      if (keptAck > 2) {
        dropping = true;
        continue;
      }
      dropping = false;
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
    }
    utterance = [];
  };

  for (const token of tokens) {
    if (token.text === "<end>") {
      if (dropping && utterance.length === 0) continue;
      finishUtterance(token);
      continue;
    }
    utterance.push(token);
  }
  if (utterance.length > 0) finishUtterance();
  return out;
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
    if (collapsed) return `${lead}${kept.join(" ")}${tail}`;
  }

  // Glued copies ("101010") only. Two copies ("1010") stay, so a real number is kept.
  if (core.length >= 6 && core.length <= 64) {
    const glued = /^(.{2,16}?)\1{2,}$/u.exec(core);
    const unit = glued?.[1] ?? "";
    if (unit && /[\p{L}\p{N}]/u.test(unit)) return `${lead}${unit}${tail}`;
  }

  const gluedTail = collapseGluedRepeatTail(core);
  if (gluedTail !== core) return `${lead}${gluedTail}${tail}`;

  const phrases = collapseRepeatedShortPhrases(text);
  if (phrases !== text) return phrases;

  return text;
}

/** "الآن. حسنًاحسنًاحسنًا" keeps one copy. Two glued copies stay. */
function collapseGluedRepeatTail(core: string): string {
  const match = /^(.*?)([\p{L}\p{M}]{2,16}?)\2{2,}$/u.exec(core);
  if (!match) return core;
  const unit = match[2] ?? "";
  if (!unit || !/[\p{L}\p{N}]/u.test(unit)) return core;
  return `${match[1] ?? ""}${unit}`;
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

function calmRepeatedShortRows(rows: SonioxXRow[]): SonioxXRow[] {
  const out: SonioxXRow[] = [];
  let lastKey: string | null = null;
  for (const row of rows) {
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

function shouldOpenNewRow(current: SonioxXRow, next: SonioxXRow, nextOrigMs?: number, live = false): boolean {
  const speakerChanged = Boolean(current.speaker && next.speaker && current.speaker !== next.speaker);
  const longPause = Boolean(
    typeof nextOrigMs === "number" &&
      typeof current.lastOrigMs === "number" &&
      nextOrigMs - current.lastOrigMs >= SAME_SPEAKER_PAUSE_MS,
  );
  const langSplit = languageChanged(current.origLang, next.origLang) &&
    (!live || realLiveLanguageTurn(current, `${next.origFinal}${next.origPartial}`));
  return speakerChanged || longPause || langSplit;
}

function spokenLiveTokens(tokens: Token[]): Token[] {
  return tokens.filter((token) => token.text && token.text !== "<end>" && token.translation_status !== "translation");
}

function spokenLiveText(tokens: Token[]): string {
  return spokenLiveTokens(tokens).map((token) => token.text).join("");
}

/**
 * Live partials are replaced every response. If the same unfinished words come
 * back with a different speaker or language tag, keep the earlier tags so the
 * line and its color do not jump.
 */
export function stabilizeLiveTokens(previous: Token[], next: Token[]): Token[] {
  if (previous.length === 0 || next.length === 0) return next;
  const prevText = spokenLiveText(previous);
  const nextText = spokenLiveText(next);
  if (!prevText || !nextText) return next;
  const continues = nextText === prevText || nextText.startsWith(prevText) || prevText.startsWith(nextText);
  if (!continues) return next;
  const prevSpoken = spokenLiveTokens(previous);
  const anchorSpeaker = prevSpoken.map((token) => speakerId(token)).find(Boolean);
  const anchorLang = prevSpoken.map((token) => token.language).find(Boolean);
  if (!anchorSpeaker && !anchorLang) return next;
  return next.map((token) => {
    if (!token.text || token.text === "<end>" || token.translation_status === "translation") return token;
    return {
      ...token,
      speaker: anchorSpeaker ?? token.speaker,
      language: anchorLang ?? token.language,
    };
  });
}

function withInheritedLiveSpeaker(last: SonioxXRow | undefined, live: SonioxXRow): SonioxXRow {
  if (!last?.speaker || live.speaker) return live;
  // A new language turn is the other party until Soniox labels them.
  // Do not paint Arabic with the English speaker's color.
  if (languageChanged(last.origLang, live.origLang)) return live;
  return { ...live, speaker: last.speaker };
}

function mergeLiveRow(base: SonioxXRow, live: SonioxXRow): SonioxXRow {
  return {
    ...base,
    origPartial: `${base.origPartial}${live.origFinal}${live.origPartial}`,
    transPartial: `${base.transPartial}${live.transFinal}${live.transPartial}`,
    origLang: base.origLang || live.origLang,
    transLang: base.transLang || live.transLang,
    speaker: base.speaker || live.speaker,
    lastOrigMs: live.lastOrigMs ?? base.lastOrigMs,
  };
}

/**
 * Attach the current non-final hypothesis onto already-built final rows so
 * dense tab-audio partials do not rebuild the committed transcript.
 */
export function attachNonFinalRows(finalized: SonioxXRow[], nonFinalTokens: Token[]): SonioxXRow[] {
  // Committed rows are already calmed. Do not collapse the live hypothesis away:
  // the speaker is still talking, and hiding that partial makes the word flash off.
  const committed = calmRepeatedShortRows(finalized);
  if (nonFinalTokens.length === 0) return committed;
  let live = rowsFromSonioxTokens(nonFinalTokens, { liveHypothesis: true }).filter(rowHasVisibleText);
  if (live.length === 0) return committed;
  const out = committed.slice();
  // A live translation with no original belongs to an already-final original.
  const lead = live[0]!;
  if (!rowHasOriginal(lead) && out.length > 0) {
    const idx = translationTargetIndex(out, { text: "", language: lead.transLang, translation_status: "translation" } as Token);
    out[idx] = mergeLiveRow(out[idx]!, lead);
    live = live.slice(1);
  }
  if (live.length === 0) return bindSpeakersByLanguage(withStableLiveRowIds(committed, out)).map(calmStutterInRow);
  if (out.length === 0) return bindSpeakersByLanguage(withStableLiveRowIds(committed, live)).map(calmStutterInRow);
  const last = out[out.length - 1]!;
  const firstLive = withInheritedLiveSpeaker(last, live[0]!);
  live = [firstLive, ...live.slice(1)];
  if (shouldOpenNewRow(last, firstLive, firstLive.lastOrigMs, true)) {
    return bindSpeakersByLanguage(withStableLiveRowIds(committed, [...out, ...live])).map(calmStutterInRow);
  }
  return bindSpeakersByLanguage(
    withStableLiveRowIds(committed, [...out.slice(0, -1), mergeLiveRow(last, firstLive), ...live.slice(1)]),
  ).map(calmStutterInRow);
}

/**
 * One color per party. If Arabic was unlabeled and speaker 2 later appears on
 * Arabic, those Arabic lines take speaker 2 so the color stays fixed.
 * Two speakers in the same language stay separate.
 */
function bindSpeakersByLanguage(rows: SonioxXRow[]): SonioxXRow[] {
  const speakersByLang = new Map<string, Set<string>>();
  for (const row of rows) {
    const lang = langBase(row.origLang);
    if (!row.speaker || !lang) continue;
    const set = speakersByLang.get(lang) ?? new Set<string>();
    set.add(row.speaker);
    speakersByLang.set(lang, set);
  }
  return rows.map((row) => {
    if (row.speaker) return row;
    const lang = langBase(row.origLang);
    const speakers = lang ? speakersByLang.get(lang) : undefined;
    if (!speakers || speakers.size !== 1) return row;
    return { ...row, speaker: [...speakers][0] };
  });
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

export function rowsFromSonioxTokens(tokens: Token[], opts?: { liveHypothesis?: boolean }): SonioxXRow[] {
  const rows: SonioxXRow[] = [];
  let current: SonioxXRow | null = null;
  let seq = 0;
  const speakers = effectiveSpokenSpeakers(tokens);
  const liveHypothesis = Boolean(opts?.liveHypothesis);

  const openRow = (speaker?: string): SonioxXRow => {
    seq += 1;
    current = emptyRow(`sx-${seq}`, speaker);
    rows.push(current);
    return current;
  };

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!;
    if (!token.text) continue;
    if (token.text === "<end>") continue;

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
      const glued = Boolean(
        current && gluedLetters(`${current.origFinal}${current.origPartial}`, token.text),
      );
      const langChanged = Boolean(
        current &&
          !midWord &&
          languageChanged(current.origLang, lang) &&
          (!liveHypothesis || (!glued && realLiveLanguageTurn(current, token.text))),
      );
      const translationOnly = Boolean(current && !rowHasOriginal(current) && rowHasVisibleText(current));
      if (
        !current ||
        (!midWord && speakerChanged) ||
        longPause ||
        langChanged ||
        translationOnly
      ) {
        current = openRow(speaker);
      } else if (!current.speaker && speaker) {
        current.speaker = speaker;
      }
      if (!current.origLang && token.language && (lang || !/\p{L}/u.test(token.text))) {
        current.origLang = token.language;
      }
      if (typeof ms === "number") current.lastOrigMs = ms;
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
    bindSpeakersByLanguage(
      rows.filter(
        (row) =>
          row.origFinal ||
          row.origPartial ||
          row.transFinal ||
          row.transPartial,
      ),
    ),
  );
}

export const ROW_STRIPE_COLOR_CLASSES = [
  "bg-blue-500",
  "bg-amber-400",
  "bg-emerald-500",
  "bg-violet-500",
  "bg-rose-500",
  "bg-cyan-500",
  "bg-orange-500",
  "bg-lime-500",
  "bg-fuchsia-500",
  "bg-teal-500",
  "bg-indigo-500",
  "bg-pink-500",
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
  const transcriptLines = rows.map((r) => calmSonioxXRepeatedText(`${r.origFinal}${r.origPartial}`));
  const translationLines = rows.map((r) =>
    calmSonioxXRepeatedText(
      applyFaithfulMeaningFixes(`${r.origFinal}${r.origPartial}`, `${r.transFinal}${r.transPartial}`),
    ),
  );
  while (translationLines.length < transcriptLines.length) translationLines.push("");
  while (transcriptLines.length < translationLines.length) transcriptLines.push("");
  return { transcriptLines, translationLines };
}

/**
 * Stripe key: speaker id only.
 * Same speaker keeps one stripe color even when they code-switch (AR↔EN).
 * Different speakers still rotate.
 */
export function stripeSlotKey(speaker: string | undefined, _origLang?: string | undefined): string {
  return normalizeSpeaker(speaker) || "unknown";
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

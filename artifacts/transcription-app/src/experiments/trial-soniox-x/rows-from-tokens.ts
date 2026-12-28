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

  for (let k = 0; k < orig.length; k++) {
    if (assigned[k]) continue;
    const prev = k > 0 ? labeledBefore(k - 1) : undefined;
    const next = k + 1 < orig.length ? labeledAt(k + 1) : undefined;
    if (prev && next && prev !== next) assigned[k] = next;
    else if (prev && next && isShortAckText(tokens[orig[k]!]!.text ?? "")) {
      // A bare "No." between two turns of the same labeled speaker is often
      // the other person. Do not paint it as the speaker on both sides.
      continue;
    } else if (prev && next) assigned[k] = prev;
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

/** Yes, no, okay, and the same short replies in Arabic. */
function isShortAckText(text: string): boolean {
  const words = text.trim().split(/\s+/u).filter(Boolean);
  if (words.length === 0 || words.length > 2) return false;
  return words.every((word) => isAck(unitKey(word)));
}

/** 4+ identical acks or numbers, or 6+ of any word, is a stuck loop — keep one. */
function shouldCollapseRun(key: string, run: number): boolean {
  if (!key) return false;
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

function phraseWords(text: string): string[] {
  return text
    .replace(/['’]/gu, "")
    .trim()
    .split(/[\s\p{P}\p{S}]+/u)
    .filter(Boolean)
    .map((word) => word.toLowerCase());
}

function loopKey(text: string): string | null {
  const ack = ackLoopKey(text);
  if (ack) return `ack:${ack}`;
  const words = phraseWords(text);
  if (words.length === 0 || words.length > SHORT_LOOP_MAX_WORDS) return null;
  const key = words.join("");
  if (!key || !/[\p{L}\p{N}]/u.test(key)) return null;
  return key;
}

/** Any spoken phrase, short or long. A stuck loop is the same phrase again. */
function phraseLoopKey(text: string): string | null {
  const short = loopKey(text);
  if (short) return short;
  const words = phraseWords(text);
  if (words.length === 0) return null;
  const key = words.join(" ");
  if (!key || !/[\p{L}\p{N}]/u.test(key)) return null;
  return key;
}

function sentenceCollapseReady(key: string, run: number): boolean {
  const bare = key.startsWith("ack:") ? key.slice(4) : key;
  const words = bare.split(" ").filter(Boolean);
  if (words.length >= 2 || bare.length > SHORT_LOOP_MAX_CHARS) return run >= 3;
  return shouldCollapseRun(bare, run);
}

function collapseRepeatedSentences(text: string): string {
  const chunks = text.split(/(?<=[.!?؟。！？])/u).filter((chunk) => chunk.length > 0);
  if (chunks.length < 3) return text;
  const kept: string[] = [];
  let collapsed = false;
  let i = 0;
  while (i < chunks.length) {
    const key = phraseLoopKey(chunks[i] ?? "");
    let j = i + 1;
    while (j < chunks.length && key && phraseLoopKey(chunks[j] ?? "") === key) j += 1;
    if (key && sentenceCollapseReady(key, j - i)) {
      kept.push(chunks[i]!);
      collapsed = true;
    } else {
      for (let k = i; k < j; k++) kept.push(chunks[k]!);
    }
    i = j;
  }
  return collapsed ? kept.join("") : text;
}

/** If the whole line is one phrase said 3+ times, return that phrase. */
function repeatedBlob(text: string): { key: string; unitWords: number; count: number } | null {
  const words = text.trim().split(/\s+/u).filter(Boolean);
  if (words.length < 3) return null;
  for (let size = Math.floor(words.length / 3); size >= 1; size--) {
    if (words.length % size !== 0) continue;
    const count = words.length / size;
    const unit = words.slice(0, size);
    const unitKeyText = phraseLoopKey(unit.join(" "));
    if (!unitKeyText) continue;
    let same = true;
    for (let copy = 1; copy < count && same; copy++) {
      const next = words.slice(copy * size, copy * size + size);
      if (phraseLoopKey(next.join(" ")) !== unitKeyText) same = false;
    }
    if (!same) continue;
    if (size === 1 && !sentenceCollapseReady(unitKeyText, count)) continue;
    return { key: unitKeyText, unitWords: size, count };
  }
  return null;
}

function repeatedBlobKey(text: string): string | null {
  return repeatedBlob(text)?.key ?? null;
}

/** Keep the first two copies of a repeated blob, and drop the rest of those tokens. */
function endOfKeptBlob(tokens: Token[], start: number, end: number, needWords: number): number {
  let words = 0;
  for (let k = start; k < end; k++) {
    words += (tokens[k]?.text ?? "").trim().split(/\s+/u).filter(Boolean).length;
    if (words >= needWords) return k + 1;
  }
  return end;
}

function ngramKey(parts: string[], start: number, size: number): string | null {
  const words = parts.slice(start, start + size).flatMap((part) => phraseWords(part));
  if (words.length < 2) return null;
  if (words.every((word) => word === words[0])) return null;
  return words.join(" ");
}

function sameNgram(parts: string[], start: number, size: number, copy: number): boolean {
  const key = ngramKey(parts, start, size);
  const offset = start + size * copy;
  return Boolean(key && key === ngramKey(parts, offset, size));
}

/** "I'm coming I'm coming I'm coming" with no periods still collapses. */
function collapseRepeatedNgrams(text: string): string {
  const m = /^(\s*)([\s\S]*?)(\s*)$/u.exec(text);
  if (!m) return text;
  const lead = m[1] ?? "";
  const core = m[2] ?? "";
  const tail = m[3] ?? "";
  const parts = core.split(/\s+/).filter(Boolean);
  if (parts.length < 6) return text;
  for (let size = Math.min(40, Math.floor(parts.length / 3)); size >= 2; size--) {
    const kept: string[] = [];
    let collapsed = false;
    let i = 0;
    while (i < parts.length) {
      let run = 1;
      if (i + size * 3 <= parts.length && sameNgram(parts, i, size, 1) && sameNgram(parts, i, size, 2)) {
        run = 3;
        while (sameNgram(parts, i, size, run)) run += 1;
      }
      if (run >= 3) {
        for (let k = 0; k < size; k++) kept.push(parts[i + k]!);
        i += size * run;
        collapsed = true;
        continue;
      }
      kept.push(parts[i]!);
      i += 1;
    }
    if (collapsed) return `${lead}${kept.join(" ")}${tail}`;
  }
  return text;
}

/** True when the line is mostly one phrase said again and again. */
export function sonioxXLooksLikeRepeatLoop(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length < 16) return false;
  const collapsed = collapseRepeatedNgrams(collapseRepeatedSentences(trimmed)).trim();
  if (repeatedBlobKey(trimmed)) return true;
  return collapsed.length > 0 && collapsed.length + 12 < trimmed.length;
}

function isTranslationTokenText(token: Token): boolean {
  return token.translation_status === "translation";
}

function utteranceEnds(text: string): boolean {
  return /[.!?؟。！？]["'”’)]?\s*$/u.test(text);
}

/**
 * Drop a stuck loop before it fills the transcript.
 * Any short word or short phrase can lock, including "I'm coming."
 * Two copies stay. The third and later copies are dropped with their
 * translations until other speech arrives.
 * Soniox docs: a final token is sent once and never changes. A repeated final
 * of the same short phrase is a stuck loop, not new speech.
 *
 * Call this on the full raw final history. A translation can arrive after the
 * repeated original, and the dropped copy must still take that translation with it.
 */
export function dropRepeatedAckFinals(tokens: Token[]): Token[] {
  const out: Token[] = [];
  let lastKey: string | null = null;
  let kept = 0;
  let droppingTranslations = false;
  let i = 0;
  while (i < tokens.length) {
    const token = tokens[i]!;
    if (!token.text || token.text === "<end>" || isTranslationTokenText(token) || !/[\p{L}\p{N}]/u.test(token.text)) {
      if (!(droppingTranslations && isTranslationTokenText(token))) out.push(token);
      i += 1;
      continue;
    }

    const start = i;
    let spoken = "";
    while (i < tokens.length) {
      const next = tokens[i]!;
      if (!next.text || next.text === "<end>" || isTranslationTokenText(next)) break;
      spoken += next.text;
      i += 1;
      if (utteranceEnds(spoken)) break;
    }

    const blob = repeatedBlob(spoken);
    const key = blob?.key ?? phraseLoopKey(spoken);
    const already = key && key === lastKey ? kept : 0;
    if (key && key === lastKey) kept += blob ? blob.count : 1;
    else {
      lastKey = key;
      kept = key ? (blob ? blob.count : 1) : 0;
    }
    const copies = blob ? blob.count : 1;
    const drop = Boolean(key && already >= 2);
    const trimBlob = Boolean(blob && !drop && already + copies > 2);
    droppingTranslations = drop || trimBlob;
    if (!drop) {
      let stop = i;
      if (trimBlob && blob) {
        const room = Math.max(0, 2 - already);
        stop = room === 0 ? start : endOfKeptBlob(tokens, start, i, blob.unitWords * room);
        kept = 2;
      }
      for (let k = start; k < stop; k++) out.push(tokens[k]!);
    }

    while (i < tokens.length) {
      const next = tokens[i]!;
      const boundary =
        next.text === "<end>" ||
        isTranslationTokenText(next) ||
        Boolean(next.text && !/[\p{L}\p{N}]/u.test(next.text));
      if (!boundary) break;
      if (!drop) out.push(next);
      i += 1;
      if (next.text === "<end>") break;
    }
  }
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

  const phrases = collapseRepeatedNgrams(collapseRepeatedSentences(core));
  const source = phrases === core ? core : phrases;
  const parts = source.split(/\s+/).filter(Boolean);
  if (parts.length >= 4) {
    const kept: string[] = [];
    let collapsed = false;
    let i = 0;
    while (i < parts.length) {
      const key = unitKey(parts[i] ?? "");
      let j = i + 1;
      while (j < parts.length && key && unitKey(parts[j] ?? "") === key) j += 1;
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
  if (source !== core) return `${lead}${source}${tail}`;

  // Glued copies ("101010") only. Two copies ("1010") stay, so a real number is kept.
  if (core.length >= 6 && core.length <= 64) {
    const glued = /^(.{2,16}?)\1{2,}$/u.exec(core);
    const unit = glued?.[1] ?? "";
    if (unit && /[\p{L}\p{N}]/u.test(unit)) return `${lead}${unit}${tail}`;
  }

  return text;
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
    const key = phraseLoopKey(orig);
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

function shouldOpenNewRow(current: SonioxXRow, next: SonioxXRow, nextOrigMs?: number): boolean {
  const speakerChanged = Boolean(current.speaker && next.speaker && current.speaker !== next.speaker);
  const unlabeledReply = Boolean(
    current.speaker && !next.speaker && isShortAckText(`${next.origFinal}${next.origPartial}`),
  );
  const speakerReturned = Boolean(!current.speaker && next.speaker);
  const longPause = Boolean(
    typeof nextOrigMs === "number" &&
      typeof current.lastOrigMs === "number" &&
      nextOrigMs - current.lastOrigMs >= SAME_SPEAKER_PAUSE_MS,
  );
  return speakerChanged || unlabeledReply || speakerReturned || longPause || languageChanged(current.origLang, next.origLang);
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
  if (nonFinalTokens.length === 0) return withUniqueRowIds(calmRepeatedShortRows(finalized));
  let live = rowsFromSonioxTokens(nonFinalTokens).filter(rowHasVisibleText);
  if (live.length === 0) return withUniqueRowIds(calmRepeatedShortRows(finalized));
  const out = finalized.slice();
  // A live translation with no original belongs to an already-final original.
  const lead = live[0]!;
  if (!rowHasOriginal(lead) && out.length > 0) {
    const idx = translationTargetIndex(out, { text: "", language: lead.transLang, translation_status: "translation" } as Token);
    out[idx] = mergeLiveRow(out[idx]!, lead);
    live = live.slice(1);
  }
  if (live.length === 0) return withUniqueRowIds(calmRepeatedShortRows(out));
  if (out.length === 0) return withUniqueRowIds(calmRepeatedShortRows(live));
  const last = out[out.length - 1]!;
  const firstLive = live[0]!;
  if (shouldOpenNewRow(last, firstLive, firstLive.lastOrigMs)) {
    return withUniqueRowIds(calmRepeatedShortRows([...out, ...live]));
  }
  return withUniqueRowIds(calmRepeatedShortRows([...out.slice(0, -1), mergeLiveRow(last, firstLive), ...live.slice(1)]));
}

/** Live rows are rebuilt from scratch, so their ids restart at sx-1 and can
 *  collide with the first committed row. React then paints the wrong line,
 *  and a short word such as "ok" flashes on and off. */
function withUniqueRowIds(rows: SonioxXRow[]): SonioxXRow[] {
  const seen = new Set<string>();
  return rows.map((row, index) => {
    if (!seen.has(row.id)) {
      seen.add(row.id);
      return row;
    }
    const id = `live-${index}-${row.id}`;
    seen.add(id);
    return { ...row, id };
  });
}

export function rowsFromSonioxTokens(tokens: Token[]): SonioxXRow[] {
  const rows: SonioxXRow[] = [];
  let current: SonioxXRow | null = null;
  let seq = 0;
  const speakers = effectiveSpokenSpeakers(tokens);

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
      const speakerReturned = Boolean(current && !current.speaker && speaker);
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
      const unlabeledReply = Boolean(
        current && current.speaker && !speaker && !midWord && isShortAckText(token.text),
      );
      // Subword pieces ("H"+"ello", "البن"+"ك") must stay one word even if LID
      // flips language on the last letter. Soniox tokens are subwords:
      // https://soniox.com/docs/translation/stt-translation
      const langChanged = Boolean(current && !midWord && languageChanged(current.origLang, lang));
      const translationOnly = Boolean(current && !rowHasOriginal(current) && rowHasVisibleText(current));
      if (
        !current ||
        (!midWord && speakerChanged) ||
        unlabeledReply ||
        speakerReturned ||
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
    rows.filter(
      (row) =>
        row.origFinal ||
        row.origPartial ||
        row.transFinal ||
        row.transPartial,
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
 * Stripe key: speaker id only.
 * Same speaker keeps one stripe color even when they code-switch (AR↔EN).
 * Different speakers still rotate.
 */
export function stripeSlotKey(speaker: string | undefined, _origLang?: string | undefined): string {
  return (speaker ?? "").trim() || "unknown";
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

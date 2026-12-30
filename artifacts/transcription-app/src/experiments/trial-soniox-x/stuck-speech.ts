/**
 * Trial · Soniox X only.
 *
 * After a quiet stretch Soniox can lock onto one short word and return it again
 * and again instead of what is being said. The transcript filters hide the
 * copies, but each one still appeared while live and then vanished: one word
 * flickering, nothing written, until Stop and Start.
 *
 * This watches the words Soniox returns. It does not look at the audio level.
 */
import type { Token } from "@soniox/speech-to-text-web";
import { shortRepeatKey } from "./rows-from-tokens";

/** The same short sentence this many times in a row, with nothing else said. */
export const REPEATS_STUCK = 5;
/** The transcript keeps two copies and hides the rest. */
const REPEATS_SHOWN = 2;
/** Live words that came and went this many times without ever being written. */
export const VANISHES_STUCK = 5;
/** A live word or two that stays unwritten. The longest seen on healthy calls was 5.5 s. */
export const UNWRITTEN_STUCK_MS = 12_000;
/** A longer sentence than this is never treated as a stuck word. */
const MAX_WORDS = 4;

type Column = { text: string; key: string | null; last: string; repeats: number };

function words(text: string): string[] {
  return text.toLowerCase().split(/[\s\p{P}\p{S}]+/u).filter(Boolean);
}

function sentenceKey(text: string): string | null {
  const parts = words(text);
  if (parts.length === 0 || parts.length > MAX_WORDS) return null;
  return shortRepeatKey(text) ?? parts.join(" ");
}

function emptyColumn(): Column {
  return { text: "", key: null, last: "", repeats: 0 };
}

export class StuckSpeech {
  private original = emptyColumn();
  private translation = emptyColumn();
  private vanished = 0;
  private live = "";
  private liveSince: number | null = null;

  /** Call for every Soniox result. True when the stream needs a fresh start. */
  push(finals: readonly Token[], live: readonly Token[], now: number): boolean {
    let wrote = false;
    let newSpeech = false;
    for (const token of finals) {
      const translated = token.translation_status === "translation";
      if (token.text === "<end>") {
        newSpeech = this.finish(this.original) || newSpeech;
        this.finish(this.translation);
        continue;
      }
      if (!translated && /[\p{L}\p{N}]/u.test(token.text)) wrote = true;
      const column = translated ? this.translation : this.original;
      column.text += token.text;
      if (/[.!?؟。！？]\s*$/u.test(token.text)) newSpeech = this.finish(column) && !translated ? true : newSpeech;
    }
    // Different words were spoken, so a repeated translation is a real one.
    if (newSpeech) this.translation = emptyColumn();

    const text = live
      .filter((token) => token.translation_status !== "translation")
      .map((token) => token.text)
      .join("")
      .trim();
    if (wrote) {
      this.vanished = 0;
      this.liveSince = null;
    } else if (this.live && !text) {
      this.vanished += 1;
    }
    this.live = text;
    if (!text || words(text).length > 2) this.liveSince = null;
    else this.liveSince ??= now;

    return (
      this.original.repeats >= REPEATS_STUCK ||
      this.translation.repeats >= REPEATS_STUCK ||
      this.vanished >= VANISHES_STUCK ||
      (this.liveSince != null && now - this.liveSince >= UNWRITTEN_STUCK_MS)
    );
  }

  /** True when these live words are one more copy that the transcript will hide. */
  hidesLive(live: readonly Token[]): boolean {
    const { key, last, repeats } = this.original;
    if (!key || repeats < REPEATS_SHOWN || !shortRepeatKey(last)) return false;
    const spoken = live.filter((token) => token.translation_status !== "translation");
    const text = spoken.map((token) => token.text).join("").trim();
    if (!text) return live.length > 0 && this.original.text === "";
    return shortRepeatKey(text) === key || words(last).join(" ").startsWith(words(text).join(" "));
  }

  /** A fresh stream: count again, but keep hiding the word that was looping. */
  restart(): void {
    const { key, last, repeats } = this.original;
    this.reset();
    if (repeats >= REPEATS_SHOWN) this.original = { text: "", key, last, repeats: REPEATS_SHOWN };
  }

  reset(): void {
    this.original = emptyColumn();
    this.translation = emptyColumn();
    this.vanished = 0;
    this.live = "";
    this.liveSince = null;
  }

  /** Close a sentence. True when it was something new. */
  private finish(column: Column): boolean {
    const text = column.text.trim();
    column.text = "";
    if (words(text).length === 0) return false;
    const key = sentenceKey(text);
    if (key && key === column.key) {
      column.repeats += 1;
      column.last = text;
      return false;
    }
    column.key = key;
    column.last = text;
    column.repeats = key ? 1 : 0;
    return true;
  }
}

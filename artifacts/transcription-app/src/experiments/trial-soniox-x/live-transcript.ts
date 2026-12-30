/**
 * Trial · Soniox X only.
 *
 * The page used to re-read every word since Start each time a new word was
 * finalized. That cost ~7 ms at 5 minutes and ~225 ms at 3 hours, so a long call
 * slowly stopped keeping up with live speech.
 *
 * Older bubbles do not change any more. Close them at a clean speaker change and
 * rebuild only the recent part. The rows are identical to a full rebuild.
 */
import type { Token } from "@soniox/speech-to-text-web";
import {
  dropRepeatedAckFinals,
  isLoopText,
  rowsFromSonioxTokens,
  SAME_SPEAKER_PAUSE_MS,
  type SonioxXRow,
} from "./rows-from-tokens";
import { stripSpokenFillers } from "./strip-fillers";

/** About five minutes of two-way speech. */
const SEAL_AT_TOKENS = 1500;
/** Always rebuilt, so late translations and speaker corrections still land. */
const KEEP_LIVE_TOKENS = 600;

function isOriginal(token: Token): boolean {
  return Boolean(token.text) && token.text !== "<end>" && token.translation_status !== "translation";
}

function letters(text: string): number {
  return text.replace(/[^\p{L}]/gu, "").length;
}

/**
 * True when a bubble certainly opens at `index` and nothing before it can
 * affect how the later tokens are read.
 */
function isCleanStart(tokens: readonly Token[], index: number): boolean {
  if (tokens[index - 1]?.text !== "<end>") return false;
  const first = tokens[index]!;
  if (!isOriginal(first) || !first.speaker || letters(first.text) < 2) return false;
  if (!/^\s/u.test(first.text) && first.text.length <= 2) return false;
  if (isLoopText(first.text)) return false;

  const before: Token[] = [];
  for (let i = index - 1; i >= 0 && before.length < 2; i--) {
    if (isOriginal(tokens[i]!)) before.push(tokens[i]!);
  }
  const [last, previous] = before;
  if (!last?.speaker || last.speaker !== previous?.speaker) return false;
  const paused =
    typeof first.end_ms === "number" &&
    typeof last.end_ms === "number" &&
    first.end_ms - last.end_ms >= SAME_SPEAKER_PAUSE_MS;
  if (first.speaker === last.speaker && !paused) return false;

  let utterance = "";
  for (let i = index; i < tokens.length && tokens[i]!.text !== "<end>"; i++) {
    if (isOriginal(tokens[i]!)) utterance += tokens[i]!.text;
  }
  const spoken = stripSpokenFillers(utterance, [first.language]);
  return spoken.split(/\s+/u).filter((word) => /\p{L}/u.test(word)).length >= 4 && !isLoopText(spoken);
}

export class LiveTranscript {
  private closed: SonioxXRow[] = [];
  private recent: Token[] = [];
  private closedSeq = 0;
  private sealAt = SEAL_AT_TOKENS;
  private cached: SonioxXRow[] | null = null;
  /** Finished turns so far. */
  endCount = 0;

  push(tokens: readonly Token[]): void {
    if (tokens.length === 0) return;
    for (const token of tokens) {
      this.recent.push(token);
      if (token.text === "<end>") this.endCount += 1;
    }
    this.cached = null;
  }

  rows(): SonioxXRow[] {
    if (this.cached) return this.cached;
    if (this.recent.length >= this.sealAt) this.closeOldRows();
    const recentRows = rowsFromSonioxTokens(dropRepeatedAckFinals(this.recent), {
      counter: { seq: this.closedSeq },
    });
    this.cached = this.closed.length > 0 ? this.closed.concat(recentRows) : recentRows;
    return this.cached;
  }

  private closeOldRows(): void {
    for (let i = this.recent.length - KEEP_LIVE_TOKENS; i > 0; i--) {
      if (!isCleanStart(this.recent, i)) continue;
      const counter = { seq: this.closedSeq };
      const old = rowsFromSonioxTokens(dropRepeatedAckFinals(this.recent.slice(0, i)), { counter });
      this.closed = this.closed.concat(old);
      this.closedSeq = counter.seq;
      this.recent = this.recent.slice(i);
      this.sealAt = SEAL_AT_TOKENS;
      return;
    }
    // One long turn with no clean break yet. Look again a little later.
    this.sealAt = this.recent.length + 200;
  }
}

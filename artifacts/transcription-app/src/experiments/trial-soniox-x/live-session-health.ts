/**
 * Soniox X: is the live connection dead while it still looks open?
 *
 * Measured on a real stream: while audio is being sent, Soniox answers at least
 * every ~1.2 s, including through 25 s of silence and breath noise. So a long gap
 * with audio still going out means the connection is gone. It does not depend on
 * how loud the call is or on which words are showing.
 */

/** Longest gap measured was 1.2 s. */
export const SERVER_SILENT_MS = 7_000;
/** The recorder makes a chunk every 120 ms, so this is ~5 s of audio with no answer. */
export const SERVER_SILENT_MIN_CHUNKS = 40;
/** The recorder ended on its own and Soniox never confirmed. */
export const FINISHING_STUCK_MS = 5_000;
/** Connecting normally takes under a second. */
export const OPENING_STUCK_MS = 15_000;

export function liveConnectionIsStuck(opts: {
  state: string;
  msInState: number;
  msSinceServerMessage: number;
  chunksSinceServerMessage: number;
}): boolean {
  if (opts.state === "FinishingProcessing") return opts.msInState >= FINISHING_STUCK_MS;
  if (opts.state === "OpeningWebSocket") return opts.msInState >= OPENING_STUCK_MS;
  if (opts.state !== "Running") return false;
  return (
    opts.msSinceServerMessage >= SERVER_SILENT_MS &&
    opts.chunksSinceServerMessage >= SERVER_SILENT_MIN_CHUNKS
  );
}

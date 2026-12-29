/**
 * Soniox X live-call health checks.
 *
 * Soniox docs: ping every 5s and treat a missing pong as a lost connection.
 * A silent drop can leave the socket looking open while audio is no longer
 * transcribed. The official web SDK used here only sends keepalive, which the
 * server does not answer, so the app has to notice a dead stream itself.
 * https://docs.soniox.com/stt/rt/connection-keepalive
 * https://docs.soniox.com/stt/rt/error-handling
 */

export const SONIOX_PING_INTERVAL_MS = 5_000;
export const SONIOX_PONG_TIMEOUT_MS = 5_000;
export const LIVE_FINISHING_STUCK_MS = 3_000;
export const LIVE_SPEECH_STALL_MS = 6_000;
export const LIVE_SPEECH_METER_MIN = 12;

const SHORT_ACK = /^(yes|yeah|yep|yup|ok|okay|no|nope|نعم|أجل|ايوه|ايوة|لا|تمام|اوكي|حسنا|حسنًا)[.!?؟]*$/iu;

export function isSonioxPong(result: unknown): boolean {
  if (!result || typeof result !== "object") return false;
  return (result as { type?: unknown }).type === "pong";
}

export function isShortAckOnly(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  const words = trimmed.split(/\s+/u).filter(Boolean);
  if (words.length === 0 || words.length > 2) return false;
  return words.every((word) => SHORT_ACK.test(word));
}

export function liveRecorderStopped(clientState: string | undefined, recorderState: string | undefined): boolean {
  return clientState === "Running" && Boolean(recorderState) && recorderState !== "recording";
}

export function liveFinishingStuck(
  clientState: string | undefined,
  finishingSince: number | null,
  now: number,
  userStopped: boolean,
): boolean {
  if (userStopped || clientState !== "FinishingProcessing" || finishingSince == null) return false;
  return now - finishingSince >= LIVE_FINISHING_STUCK_MS;
}

export function livePongMissing(opts: {
  now: number;
  pingSentAt: number | null;
  lastAliveAt: number;
}): boolean {
  if (opts.pingSentAt == null) return false;
  if (opts.lastAliveAt >= opts.pingSentAt) return false;
  return opts.now - opts.pingSentAt >= SONIOX_PONG_TIMEOUT_MS;
}

/**
 * Tab audio can still show a level after Soniox stops writing. If people are
 * speaking and the live line is only a stuck short reply, reopen the stream.
 */
export function liveSpeechStalled(opts: {
  meterLevel: number;
  now: number;
  lastFinalAt: number;
  liveText: string;
}): boolean {
  if (opts.meterLevel < LIVE_SPEECH_METER_MIN) return false;
  if (opts.now - opts.lastFinalAt < LIVE_SPEECH_STALL_MS) return false;
  const live = opts.liveText.trim();
  return live.length === 0 || isShortAckOnly(live);
}

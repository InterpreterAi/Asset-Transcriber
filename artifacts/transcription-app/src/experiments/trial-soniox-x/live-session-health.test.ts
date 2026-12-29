import { describe, expect, it } from "vitest";
import {
  isShortAckOnly,
  isSonioxPong,
  liveFinishingStuck,
  livePongMissing,
  liveRecorderStopped,
  liveSpeechStalled,
} from "./live-session-health";

describe("live session health", () => {
  it("recognizes a Soniox pong and ignores a transcript response", () => {
    expect(isSonioxPong({ type: "pong", id: 7 })).toBe(true);
    expect(isSonioxPong({ tokens: [], finished: false })).toBe(false);
  });

  it("treats a missing pong as a lost connection after 5 seconds", () => {
    expect(livePongMissing({ now: 10_000, pingSentAt: 4_000, lastAliveAt: 3_000 })).toBe(true);
    expect(livePongMissing({ now: 8_000, pingSentAt: 4_000, lastAliveAt: 3_000 })).toBe(false);
    expect(livePongMissing({ now: 10_000, pingSentAt: 4_000, lastAliveAt: 4_500 })).toBe(false);
  });

  it("reopens when the recorder stops while the call is still running", () => {
    expect(liveRecorderStopped("Running", "inactive")).toBe(true);
    expect(liveRecorderStopped("Running", "paused")).toBe(true);
    expect(liveRecorderStopped("Running", "recording")).toBe(false);
    expect(liveRecorderStopped("FinishingProcessing", "inactive")).toBe(false);
  });

  it("reopens a finish that never completes unless the user pressed Stop", () => {
    expect(liveFinishingStuck("FinishingProcessing", 1_000, 4_000, false)).toBe(true);
    expect(liveFinishingStuck("FinishingProcessing", 1_000, 4_000, true)).toBe(false);
    expect(liveFinishingStuck("Running", 1_000, 4_000, false)).toBe(false);
  });

  it("treats a stuck Yes with a moving meter as a stalled call", () => {
    expect(isShortAckOnly("Yes.")).toBe(true);
    expect(isShortAckOnly("Can you repeat the date?")).toBe(false);
    expect(liveSpeechStalled({
      meterLevel: 38,
      now: 12_000,
      lastFinalAt: 5_000,
      liveText: "Yes.",
    })).toBe(true);
    expect(liveSpeechStalled({
      meterLevel: 38,
      now: 12_000,
      lastFinalAt: 5_000,
      liveText: "Can you repeat the date?",
    })).toBe(false);
    expect(liveSpeechStalled({
      meterLevel: 2,
      now: 12_000,
      lastFinalAt: 5_000,
      liveText: "Yes.",
    })).toBe(false);
  });
});

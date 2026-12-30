import { describe, expect, it } from "vitest";
import { liveConnectionIsStuck } from "./live-session-health";

const running = { state: "Running", msInState: 600_000, msSinceServerMessage: 1_200, chunksSinceServerMessage: 10 };

describe("liveConnectionIsStuck", () => {
  it("leaves a healthy call alone, including a silent one Soniox still answers", () => {
    expect(liveConnectionIsStuck(running)).toBe(false);
  });

  it("reopens when audio goes out and Soniox stops answering", () => {
    expect(liveConnectionIsStuck({ ...running, msSinceServerMessage: 11_000, chunksSinceServerMessage: 90 })).toBe(true);
  });

  it("does not reopen when we sent no audio (shared tab paused, laptop asleep)", () => {
    expect(liveConnectionIsStuck({ ...running, msSinceServerMessage: 60_000, chunksSinceServerMessage: 2 })).toBe(false);
  });

  it("reopens a finish or a connect that never completes", () => {
    expect(liveConnectionIsStuck({ ...running, state: "FinishingProcessing", msInState: 6_000 })).toBe(true);
    expect(liveConnectionIsStuck({ ...running, state: "FinishingProcessing", msInState: 1_000 })).toBe(false);
    expect(liveConnectionIsStuck({ ...running, state: "OpeningWebSocket", msInState: 16_000 })).toBe(true);
    expect(liveConnectionIsStuck({ ...running, state: "OpeningWebSocket", msInState: 2_000 })).toBe(false);
  });
});

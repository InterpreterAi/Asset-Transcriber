import { describe, expect, it } from "vitest";
import { shouldOpenMicrophoneForProbe } from "./use-audio-devices";

describe("shouldOpenMicrophoneForProbe", () => {
  it("never opens the mic when the device list changes", () => {
    expect(shouldOpenMicrophoneForProbe({
      reason: "devicechange",
      micModeSelected: true,
      alreadyProbed: false,
    })).toBe(false);
    expect(shouldOpenMicrophoneForProbe({
      reason: "devicechange",
      micModeSelected: false,
      alreadyProbed: false,
    })).toBe(false);
  });

  it("opens the mic once when Mic mode is selected, and not again", () => {
    expect(shouldOpenMicrophoneForProbe({
      reason: "select",
      micModeSelected: true,
      alreadyProbed: false,
    })).toBe(true);
    expect(shouldOpenMicrophoneForProbe({
      reason: "select",
      micModeSelected: true,
      alreadyProbed: true,
    })).toBe(false);
  });

  it("does not open the mic in Tab Audio", () => {
    expect(shouldOpenMicrophoneForProbe({
      reason: "select",
      micModeSelected: false,
      alreadyProbed: false,
    })).toBe(false);
  });

  it("opens the mic when the user presses Refresh", () => {
    expect(shouldOpenMicrophoneForProbe({
      reason: "refresh",
      micModeSelected: false,
      alreadyProbed: true,
    })).toBe(true);
  });
});

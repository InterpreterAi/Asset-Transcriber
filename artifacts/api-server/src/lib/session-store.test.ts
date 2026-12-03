import assert from "node:assert/strict";
import { describe, it, beforeEach } from "node:test";
import {
  applyLiveSnapshotMicLabel,
  applyLiveSnapshotTabTitle,
  ensureLiveSnapshot,
  isFreshSessionHeartbeat,
  isPlaceholderAudioLabel,
  liveSessionPresence,
  sanitizeSharedTabTitle,
  sessionStore,
} from "./session-store.js";

describe("admin live presence", () => {
  beforeEach(() => sessionStore.clear());

  it("treats a placeholder Live label as not a mic/tab source", () => {
    assert.equal(isPlaceholderAudioLabel("Live"), true);
    assert.equal(isPlaceholderAudioLabel("Browser Tab Audio"), false);
    assert.equal(isPlaceholderAudioLabel("MacBook Pro Microphone"), false);
  });

  it("counts a fresh heartbeat as live without inventing a microphone", () => {
    const now = Date.now();
    const p = liveSessionPresence(9, new Date(now - 5_000), now);
    assert.equal(p.hasSnapshot, true);
    assert.equal(p.micLabel, null);
  });

  it("keeps tab vs mic from the client heartbeat", () => {
    ensureLiveSnapshot(3, { langA: "en", langB: "ar" });
    applyLiveSnapshotMicLabel(3, "Browser Tab Audio");
    const p = liveSessionPresence(3, new Date(), Date.now());
    assert.equal(p.hasSnapshot, true);
    assert.equal(p.micLabel, "Browser Tab Audio");
    assert.equal(p.tabTitle, null);
  });

  it("shows the mirrored tab title on a tab session and clears it for a microphone", () => {
    ensureLiveSnapshot(4, { langA: "en", langB: "ar" });
    applyLiveSnapshotMicLabel(4, "Browser Tab Audio");
    applyLiveSnapshotTabTitle(4, "  Portal  ", true);
    assert.equal(liveSessionPresence(4, new Date(), Date.now()).tabTitle, "Portal");

    applyLiveSnapshotTabTitle(4, "Browser Tab Audio", true);
    assert.equal(liveSessionPresence(4, new Date(), Date.now()).tabTitle, null);

    applyLiveSnapshotTabTitle(4, "https://interpreters.propio-ls.com/Login?ReturnUrl=%2FPortal", true);
    assert.equal(
      liveSessionPresence(4, new Date(), Date.now()).tabTitle,
      "https://interpreters.propio-ls.com/Login?ReturnUrl=%2FPortal",
    );

    applyLiveSnapshotMicLabel(4, "MacBook Pro Microphone");
    const mic = liveSessionPresence(4, new Date(), Date.now());
    assert.equal(mic.micLabel, "MacBook Pro Microphone");
    assert.equal(mic.tabTitle, null);
    assert.equal(sanitizeSharedTabTitle("screen"), null);
    assert.equal(sanitizeSharedTabTitle("a".repeat(200))?.length, 160);
  });

  it("parses lastActivityAt ISO strings from Postgres", () => {
    assert.equal(isFreshSessionHeartbeat(new Date().toISOString()), true);
  });
});

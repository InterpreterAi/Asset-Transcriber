import { afterEach, describe, expect, it, vi } from "vitest";
import {
  flushAdminSessionTranscriptDownload,
  isAdminTranscriptDownloadOwner,
  setAdminTranscriptDownloadOwner,
  stageAdminSessionTranscript,
} from "./admin-session-transcript-download";

const lines = [{ original: "hello", translation: "hola" }];

function stubDownload() {
  const saved: string[] = [];
  vi.stubGlobal("document", {
    body: { appendChild() {} },
    createElement() {
      const el = {
        href: "",
        download: "",
        rel: "",
        click() { saved.push(el.download); },
        remove() {},
      };
      return el;
    },
  });
  vi.stubGlobal("URL", {
    createObjectURL: () => "blob:test",
    revokeObjectURL: () => {},
  });
  vi.stubGlobal("window", { setTimeout: () => 0 });
  return saved;
}

describe("admin transcript download owner", () => {
  afterEach(() => {
    setAdminTranscriptDownloadOwner(null);
    vi.unstubAllGlobals();
  });

  it("accepts only a signed-in admin account", () => {
    expect(isAdminTranscriptDownloadOwner({ isAdmin: true, email: "admin@example.com" })).toBe(true);
    expect(isAdminTranscriptDownloadOwner({ isAdmin: true })).toBe(true);
    expect(isAdminTranscriptDownloadOwner({ isAdmin: false, email: "admin@example.com" })).toBe(false);
    expect(isAdminTranscriptDownloadOwner({ isAdmin: false })).toBe(false);
    expect(isAdminTranscriptDownloadOwner(null)).toBe(false);
  });

  it("does not save a file for any other account", () => {
    const saved = stubDownload();
    setAdminTranscriptDownloadOwner({ isAdmin: false, email: "user@example.com" });
    stageAdminSessionTranscript({ sessionId: 1, langA: "en", langB: "es", lines });
    flushAdminSessionTranscriptDownload();
    expect(saved).toEqual([]);
  });

  it("drops a staged file when a different account is signed in", () => {
    const saved = stubDownload();
    setAdminTranscriptDownloadOwner({ isAdmin: true, email: "admin@example.com" });
    stageAdminSessionTranscript({ sessionId: 2, langA: "en", langB: "es", lines });
    setAdminTranscriptDownloadOwner({ isAdmin: false, email: "user@example.com" });
    setAdminTranscriptDownloadOwner({ isAdmin: true, email: "admin@example.com" });
    flushAdminSessionTranscriptDownload();
    expect(saved).toEqual([]);
  });

  it("saves one file for the admin account", () => {
    const saved = stubDownload();
    setAdminTranscriptDownloadOwner({ isAdmin: true, email: "admin@example.com" });
    stageAdminSessionTranscript({ sessionId: 3, langA: "en", langB: "es", lines });
    flushAdminSessionTranscriptDownload();
    flushAdminSessionTranscriptDownload();
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatch(/^interpreterai-transcript-.*-s3\.txt$/);
  });
});

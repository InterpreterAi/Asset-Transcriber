// In-memory store for live session snapshots.
// Data lives only while the session is active — never written to disk or DB.
// Cleared when session ends (via stop or terminate).

export interface SessionSnapshot {
  langA:       string;
  langB:       string;
  micLabel:    string;
  /** Title text of the browser tab being mirrored. Absent for a microphone. */
  tabTitle?:   string;
  transcript:  string;
  translation: string;
  /** Parallel rows per finalized segment (from client buffers). Preferred for admin UI so embedded newlines in speech do not split rows. */
  transcriptLines?: string[];
  translationLines?: string[];
  /** Monotonic per client session — stale snapshot PUTs (out-of-order HTTP) are ignored. */
  snapshotSeq?: number;
  /** User workspace viewer prefs — admin live view mirrors these. */
  viewerTheme?: "light" | "dark";
  workspaceFontPx?: number;
  layoutMode?: "stacked" | "side-by-side";
  updatedAt:   number;
}

export const sessionStore = new Map<number, SessionSnapshot>();

/** Heartbeats keep lastActivityAt fresh. Treat that as a live connection even without a transcript snapshot. */
export const LIVE_SESSION_HEARTBEAT_MS = 45_000;

export const TAB_AUDIO_SNAPSHOT_LABEL = "Browser Tab Audio";

const GENERIC_TAB_TITLES = new Set([
  "screen",
  "window",
  "monitor",
  "browser",
  "tab",
  "display",
  "current tab",
  "browser tab",
  "tab audio",
  "browser tab audio",
  "web-contents-media-stream",
]);

export function isTabAudioMicLabel(label: string | null | undefined): boolean {
  const l = (label ?? "").trim().toLowerCase();
  return l === "browser tab audio" || l === "tab audio";
}

/** Keep a real tab title. Drop empty, generic, and internal capture names. */
export function sanitizeSharedTabTitle(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const collapsed = raw.replace(/[\u0000-\u001F\u007F]/g, " ").replace(/\s+/g, " ").trim();
  if (!collapsed) return null;
  const clipped = collapsed.length > 160 ? collapsed.slice(0, 160).trim() : collapsed;
  const lower = clipped.toLowerCase();
  if (GENERIC_TAB_TITLES.has(lower)) return null;
  if (lower.startsWith("web-contents-media-stream")) return null;
  return clipped;
}

export function isPlaceholderAudioLabel(label: string | null | undefined): boolean {
  const l = (label ?? "").trim().toLowerCase();
  return !l || l === "live" || l === "connecting" || l === "connecting…";
}

function activityTimeMs(lastActivityAt: Date | string | null | undefined): number | null {
  if (lastActivityAt == null) return null;
  const t = lastActivityAt instanceof Date ? lastActivityAt.getTime() : Date.parse(String(lastActivityAt));
  return Number.isFinite(t) ? t : null;
}

export function isFreshSessionHeartbeat(
  lastActivityAt: Date | string | null | undefined,
  nowMs = Date.now(),
): boolean {
  const t = activityTimeMs(lastActivityAt);
  return t != null && nowMs - t <= LIVE_SESSION_HEARTBEAT_MS;
}

function realMicLabel(raw: string | null | undefined): string | null {
  const label = (raw ?? "").trim();
  if (!label || isPlaceholderAudioLabel(label)) return null;
  return label;
}

export function liveSessionPresence(
  sessionId: number,
  lastActivityAt: Date | string | null | undefined,
  nowMs = Date.now(),
): { hasSnapshot: boolean; micLabel: string | null; tabTitle: string | null } {
  const id = Number(sessionId);
  const snap = Number.isFinite(id) ? sessionStore.get(id) : undefined;
  const heartbeatFresh = isFreshSessionHeartbeat(lastActivityAt, nowMs);
  const micLabel = realMicLabel(snap?.micLabel);
  return {
    hasSnapshot: Boolean(snap) || heartbeatFresh,
    micLabel,
    tabTitle: isTabAudioMicLabel(micLabel) ? (snap?.tabTitle ?? null) : null,
  };
}

/** First-seen marker so admin does not label a heartbeating session as a ghost. */
export function ensureLiveSnapshot(
  sessionId: number,
  opts?: { langA?: string | null; langB?: string | null; micLabel?: string },
): void {
  const id = Number(sessionId);
  if (!Number.isFinite(id) || id <= 0 || sessionStore.has(id)) return;
  const langA = (opts?.langA ?? "").trim() || "en";
  let langB = (opts?.langB ?? "").trim() || "ar";
  if (langB === langA) langB = langA === "en" ? "ar" : "en";
  sessionStore.set(id, {
    langA,
    langB,
    micLabel: realMicLabel(opts?.micLabel) ?? "",
    transcript: "",
    translation: "",
    updatedAt: Date.now(),
  });
}

/** Heartbeat / snapshot can name Mic vs Tab without waiting for transcript text. */
export function applyLiveSnapshotMicLabel(sessionId: number, micLabel: unknown): void {
  const id = Number(sessionId);
  const label = realMicLabel(typeof micLabel === "string" ? micLabel : null);
  if (!Number.isFinite(id) || id <= 0 || !label) return;
  const prev = sessionStore.get(id);
  if (prev) {
    const clearTitle = !isTabAudioMicLabel(label) && Boolean(prev.tabTitle);
    if (prev.micLabel === label && !clearTitle) return;
    sessionStore.set(id, {
      ...prev,
      micLabel: label,
      ...(clearTitle ? { tabTitle: undefined } : {}),
      updatedAt: Date.now(),
    });
    return;
  }
  ensureLiveSnapshot(id, { micLabel: label });
}

/**
 * Heartbeat sends the shared tab's title separately from "Browser Tab Audio".
 * `present` is false when an older client omitted the field — leave the stored title alone.
 * A microphone session clears any title.
 */
export function applyLiveSnapshotTabTitle(sessionId: number, tabTitle: unknown, present: boolean): void {
  if (!present) return;
  const id = Number(sessionId);
  if (!Number.isFinite(id) || id <= 0) return;
  const prev = sessionStore.get(id);
  if (!prev) return;
  const next = isTabAudioMicLabel(prev.micLabel)
    ? sanitizeSharedTabTitle(tabTitle) ?? undefined
    : undefined;
  if ((prev.tabTitle ?? undefined) === next) return;
  sessionStore.set(id, { ...prev, tabTitle: next, updatedAt: Date.now() });
}


/**
 * Local transcript file for one account only: the signed-in admin
 * mmorsyy1@gmail.com. Every other account, including other admins, is ignored.
 * Stop on a click saves it immediately. An automatic stop only stages the text;
 * the next Start click saves that file. Nothing is uploaded.
 */

/** The only account that may save a session transcript to the computer. */
export const ADMIN_TRANSCRIPT_OWNER_EMAIL = "mmorsyy1@gmail.com";

export type AdminTranscriptLine = {
  original: string;
  translation: string;
  speaker?: string;
};

type PendingDownload = {
  key: string;
  filename: string;
  body: string;
};

let pending: PendingDownload | null = null;
let savedKey: string | null = null;
let armed = false;

export function isAdminTranscriptDownloadOwner(
  user: { isAdmin?: boolean | null; email?: string | null } | null | undefined,
): boolean {
  if (!user?.isAdmin) return false;
  return (user.email ?? "").trim().toLowerCase() === ADMIN_TRANSCRIPT_OWNER_EMAIL;
}

/** Call on each signed-in account. Anyone else drops a staged file so it cannot save later. */
export function setAdminTranscriptDownloadOwner(
  user: { isAdmin?: boolean | null; email?: string | null } | null | undefined,
): void {
  armed = isAdminTranscriptDownloadOwner(user);
  if (!armed) pending = null;
}

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

export function formatAdminSessionTranscript(input: {
  sessionId: number | null;
  langA: string;
  langB: string;
  lines: AdminTranscriptLine[];
  when?: Date;
}): PendingDownload | null {
  const usable = input.lines
    .map((line) => ({
      original: line.original.replace(/\s+/g, " ").trim(),
      translation: line.translation.replace(/\s+/g, " ").trim(),
      speaker: line.speaker?.trim() || undefined,
    }))
    .filter((line) => line.original.length > 0 || line.translation.length > 0);
  if (usable.length === 0) return null;

  const when = input.when ?? new Date();
  const stamp =
    `${when.getFullYear()}${pad(when.getMonth() + 1)}${pad(when.getDate())}` +
    `-${pad(when.getHours())}${pad(when.getMinutes())}${pad(when.getSeconds())}`;
  const sessionBit = input.sessionId != null ? `-s${input.sessionId}` : "";
  const filename = `interpreterai-transcript-${stamp}${sessionBit}.txt`;
  const blocks = usable.map((line, index) => {
    const speaker = line.speaker ? `Speaker ${line.speaker}\n` : "";
    return `${index + 1}\n${speaker}Original: ${line.original}\nTranslation: ${line.translation}`;
  });
  const body = [
    "InterpreterAI transcript",
    input.sessionId != null ? `Session ${input.sessionId}` : "Session",
    `${when.getFullYear()}-${pad(when.getMonth() + 1)}-${pad(when.getDate())} ${pad(when.getHours())}:${pad(when.getMinutes())}`,
    `${input.langA} → ${input.langB}`,
    "",
    blocks.join("\n\n"),
    "",
  ].join("\n");
  const key = `${input.sessionId ?? "x"}:${usable.length}:${usable[0]?.original.slice(0, 48) ?? ""}:${usable[usable.length - 1]?.translation.slice(-48) ?? ""}`;
  return { key, filename, body };
}

/** Remember the session text. Does not touch the network or the page. */
export function stageAdminSessionTranscript(input: {
  sessionId: number | null;
  langA: string;
  langB: string;
  lines: AdminTranscriptLine[];
}): void {
  if (!armed) return;
  const job = formatAdminSessionTranscript(input);
  if (!job) return;
  if (job.key === savedKey) return;
  pending = job;
}

/** Save the staged file. Call this inside the Stop or Start click, before any await. */
export function flushAdminSessionTranscriptDownload(): void {
  if (!armed) {
    pending = null;
    return;
  }
  const job = pending;
  if (!job || typeof document === "undefined") return;
  pending = null;
  savedKey = job.key;
  const blob = new Blob([job.body], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = job.filename;
  anchor.rel = "noopener";
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

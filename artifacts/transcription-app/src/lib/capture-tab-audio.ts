/**
 * Tab-audio capture via getDisplayMedia.
 *
 * Chrome/Edge can return a tab audio track. Firefox's picker often rejects
 * Chrome-only constraints (`displaySurface`, suppressLocalAudioPlayback, …)
 * so Start appears to do nothing. Firefox also historically returns no audio
 * tracks, and stopping the video track can end audio when it does exist.
 */

export type TabAudioCapture = {
  audioStream: MediaStream;
  displayStream: MediaStream;
  /** Words on the shared browser tab. No icon. Null when the browser does not provide a title. */
  tabTitle: string | null;
  stop: () => void;
};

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

function looksLikeAudioDevice(label: string): boolean {
  return /microphone|\bmic\b|airpod|headset|headphone|speaker|realtek|built-in|usb audio/i.test(label);
}

/** Chrome/Edge put `document.title` on the captured video track. The icon is not included. */
export function tabTitleFromDisplayStream(stream: {
  getVideoTracks?: () => Array<{ label?: string }>;
  getAudioTracks?: () => Array<{ label?: string }>;
}): string | null {
  const fromVideo = sanitizeSharedTabTitle(stream.getVideoTracks?.()[0]?.label);
  if (fromVideo) return fromVideo;
  const fromAudio = sanitizeSharedTabTitle(stream.getAudioTracks?.()[0]?.label);
  if (!fromAudio || looksLikeAudioDevice(fromAudio)) return null;
  return fromAudio;
}

export function isFirefoxBrowser(userAgent = typeof navigator === "undefined" ? "" : navigator.userAgent): boolean {
  return /firefox/i.test(userAgent) && !/seamonkey/i.test(userAgent);
}

export function isGetDisplayMediaCancel(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const name = "name" in err ? String((err as { name?: unknown }).name) : "";
  return name === "NotAllowedError" || name === "AbortError";
}

export function tabAudioMissingTrackMessage(userAgent?: string): string {
  if (isFirefoxBrowser(userAgent)) {
    return "Firefox cannot capture another tab’s audio. Use Chrome or Edge for Tab Audio, or switch to Microphone.";
  }
  return "No tab audio was captured. Choose a browser tab (not a window) and enable sharing audio, then try again.";
}

export const ENTIRE_SCREEN_TAB_AUDIO_MESSAGE =
  "Share one call tab, not your entire screen. Choose the browser tab with the call and turn on Share tab audio.";

type ChromeDisplayMediaOptions = DisplayMediaStreamOptions & {
  /** Hide “Entire screen” in Chrome’s picker. */
  monitorTypeSurfaces?: "include" | "exclude";
  /** Do not offer this InterpreterAI tab. */
  selfBrowserSurface?: "include" | "exclude";
  /** Do not let the user switch the shared surface after it starts. */
  surfaceSwitching?: "include" | "exclude";
  /** Do not offer system audio. */
  systemAudio?: "include" | "exclude";
};

const CHROME_TAB_OPTIONS: ChromeDisplayMediaOptions = {
  video: {
    displaySurface: "browser",
  } as MediaTrackConstraints,
  audio: {
    echoCancellation: false,
    noiseSuppression: false,
    autoGainControl: false,
    suppressLocalAudioPlayback: false,
  } as MediaTrackConstraints,
  monitorTypeSurfaces: "exclude",
  selfBrowserSurface: "exclude",
  surfaceSwitching: "exclude",
  systemAudio: "exclude",
};

const BASIC_TAB_OPTIONS: DisplayMediaStreamOptions = {
  video: true,
  audio: true,
};

function keepDisplayVideoAlive(displayStream: MediaStream): () => void {
  const videoTracks = displayStream.getVideoTracks();
  if (videoTracks.length === 0 || typeof document === "undefined") return () => {};
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.autoplay = true;
  video.setAttribute("aria-hidden", "true");
  video.style.cssText = "position:fixed;width:1px;height:1px;opacity:0;pointer-events:none;left:-9999px;bottom:0";
  video.srcObject = new MediaStream(videoTracks);
  document.body.appendChild(video);
  void video.play().catch(() => { /* autoplay can fail; tracks still stay live */ });
  return () => {
    video.pause();
    video.srcObject = null;
    video.remove();
  };
}

async function requestDisplayStream(): Promise<MediaStream> {
  if (!navigator.mediaDevices?.getDisplayMedia) {
    throw new Error("Tab audio is not supported in this browser. Use Chrome or Edge, or switch to Microphone.");
  }
  const first = isFirefoxBrowser() ? BASIC_TAB_OPTIONS : CHROME_TAB_OPTIONS;
  try {
    return await navigator.mediaDevices.getDisplayMedia(first);
  } catch (err) {
    if (isGetDisplayMediaCancel(err)) throw err;
    return await navigator.mediaDevices.getDisplayMedia(BASIC_TAB_OPTIONS);
  }
}

function displaySurfaceOf(track: MediaStreamTrack): string | undefined {
  const settings = track.getSettings?.();
  const surface = settings && "displaySurface" in settings ? settings.displaySurface : undefined;
  return typeof surface === "string" ? surface : undefined;
}

export async function captureTabAudio(): Promise<TabAudioCapture> {
  const displayStream = await requestDisplayStream();
  const videoTrack = displayStream.getVideoTracks()[0];
  if (videoTrack && displaySurfaceOf(videoTrack) === "monitor") {
    displayStream.getTracks().forEach((t) => t.stop());
    throw new Error(ENTIRE_SCREEN_TAB_AUDIO_MESSAGE);
  }

  const liveAudio = displayStream.getAudioTracks().filter((t) => t.readyState === "live");
  if (liveAudio.length === 0) {
    displayStream.getTracks().forEach((t) => t.stop());
    throw new Error(tabAudioMissingTrackMessage());
  }
  // One live track. Extra copies compete with the call tab.
  const [audioTrack, ...extraAudio] = liveAudio;
  extraAudio.forEach((t) => t.stop());

  // Keep the video track running. Stopping it on Firefox (and some Chrome
  // builds) also ends the audio track, so Start appears to capture nothing.
  const releaseVideo = keepDisplayVideoAlive(displayStream);
  const audioStream = new MediaStream([audioTrack!]);
  const tabTitle = tabTitleFromDisplayStream(displayStream);

  const stop = () => {
    releaseVideo();
    displayStream.getTracks().forEach((t) => t.stop());
    audioStream.getTracks().forEach((t) => t.stop());
  };

  return { audioStream, displayStream, tabTitle, stop };
}

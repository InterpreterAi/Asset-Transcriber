/** Client transcription + translation dispatch (single canonical hook). dailyCapRef + heartbeat cap for daily limits. */
import { useRef, useState, useCallback, useEffect, useLayoutEffect, type MutableRefObject } from "react";
import { useGetTranscriptionToken, useStartSession } from "@workspace/api-client-react";
import { buildSonioxInterpreterContext } from "@/lib/interpreter-stt-context";
import {
  buildSonioxLanguageHints,
  sonioxHintCorrespondsToWorkspaceLang,
  sonioxRealtimeSessionTuning,
  stableSonioxBilingualOrder,
  workspacePairMemberForSonioxHint,
} from "@/lib/soniox-stt-language-hints";
import {
  getTranslationTypographyMeta,
  wrapAsciiDigitRunsWithLtrSpans,
} from "@/lib/wrap-ltr-numbers";
import { readGlossaryStrictEnabled, GLOSSARY_CHANGED_EVENT } from "@/lib/glossary-strict-storage";
import {
  createWorkspaceCopyButton,
  installWorkspaceSelectionPaintDeferral,
  markWorkspaceSelectableRoot,
  markWorkspaceSelectableText,
  runWorkspaceDomMutation,
  shouldPauseWorkspaceDomPaint,
} from "@/lib/workspace-text-selection";
import { readTerminologyMode } from "@/lib/terminology-mode-storage";
import { forgetSessionPresence, presenceFields, rememberSessionPresence } from "@/lib/session-presence";
import {
  flushAdminSessionTranscriptDownload,
  stageAdminSessionTranscript,
} from "@/lib/admin-session-transcript-download";
import {
  logSttPipelineReportConsole,
  recordSttSegmentClose,
  recordSttWsFrame,
  recordTranslationDispatch,
  recordTranslationFetchException,
  recordTranslationLiveDebounceSchedule,
  recordTranslationUiBlankAfterFetch,
  resetSttPipelineInstrumentationSession,
} from "@/hooks/stt-pipeline-instrumentation";
import type { PrimaryApiTraceExit } from "@/hooks/live-blank-trace";
import {
  liveBlankTraceClusterBlank,
  liveBlankTraceDispatchStart,
  liveBlankTraceEnabled,
  liveBlankTraceFetchAttempt,
  liveBlankTraceFetchPack,
  liveBlankTraceGetLastWsSnapshot,
  liveBlankTraceGuard,
  liveBlankTracePaintAppliedLive,
  liveBlankTracePaintSuppressed,
  liveBlankTracePrimaryApiEvent,
  liveBlankTraceSessionReset,
  liveBlankTraceUntranslatedCopy,
  maybeSnippet,
} from "@/hooks/live-blank-trace";
import {
  effectiveSemanticStabilityMs,
  endsWithSemanticClausePunctuation,
  isMaterialSonioxFinalAdvance,
  morsyUsesSemanticStabilizedLivePreview,
  MORSY_SEMANTIC_LONG_UNPUNCTUATED_TAIL_ADD_MS,
  MORSY_SEMANTIC_MIN_WORD_DELTA_WITHOUT_FINAL,
  MORSY_SEMANTIC_PAUSE_MS,
  MORSY_SEMANTIC_PUNCT_STABILITY_DISCOUNT_MS,
  MORSY_SEMANTIC_STABILITY_BASE_MS,
  MORSY_SEMANTIC_STABILITY_MIN_MS,
  MORSY_SEMANTIC_TRAILING_DEBOUNCE_MS,
  MORSY_SEMANTIC_UNSTABLE_TAIL_MIN_WORDS,
  suppressNearDuplicateLivePreview,
  withholdLivePreviewForUnresolvedThought,
} from "@/hooks/morsy-intercall-orchestrator";
import {
  liveDirectionTraceApiRequest,
  liveDirectionTraceDispatchResolve,
  liveDirectionTraceEnabled,
  liveDirectionTraceFetchResult,
  liveDirectionTraceNextSeq,
  liveDirectionTraceSameLanguageFailure,
  liveDirectionTraceSessionReset,
  liveDirectionTraceSnippet,
  liveDirectionTraceTryLock,
  liveDirectionTraceWsLang,
} from "@/hooks/live-direction-trace";
import { applyGlossaryPostProcess } from "../experiments/basic-morsy-urgent/canonAppendWs/utils/glossary-post-process";
import { TRIAL_FEEDBACK_REQUIRED_EVENT } from "@/components/EarlyTrialFeedbackPrompt";
import {
  chunkV2GlossaryToSonioxTerms,
  fetchChunkV2GlossaryForPair,
  type ChunkV2GlossaryEntry,
} from "../experiments/basic-morsy-urgent/canonAppendWs/utils/chunk-v2-glossary";
import {
  committedOrigDomIntegrityTraceEnabled,
  emitCommittedOrigDomContainerWipe,
  emitCommittedOrigDomDetachPreNull,
  emitCommittedOrigDomMutation,
  emitCommittedOrigDomOrchestration,
  emitCommittedOrigDomPassiveSample,
  emitMorsyUrgentNfReflowTrace,
  emitMorsyUrgentViewportLayoutTrace,
  registerCommittedOrigDomIntegrityTraceStrictScopeGate,
} from "@/hooks/committed-originals-dom-instrumentation";
import {
  appendDataLockedOnly,
  morsyIntercallIsolatedSandboxSegment,
  morsyIsolatedVerbatimRawNfHypothesis,
  morsyUrgentAppendOnlyTranscriptDomPath,
  primeMorsyIsolatedCommittedTextNode,
  projectCommittedOriginalsVisibleUtf16,
  reconcileCommittedTextNodeFromLockedString,
} from "@/hooks/morsy-isolated-transcript-canonical";
import { gateCanonAppendWsIsolatedRebuild, planUsesCanonAppendWsStt } from "@/experiments/basic-morsy-urgent/canonAppendWs/gate";
import {
  planUsesOpenAiLegacy2CleanTranslation,
  planUsesHetznerCanonStreamingStt,
} from "@/lib/utils";
import {
  CanonAppendWsIsolatedRuntime,
  type CanonFrozenRowPayload,
  type CanonRowDualBufferPayload,
} from "@/experiments/basic-morsy-urgent/canonAppendWs/integration/canon-append-ws-runtime";
import { utteranceCommittedText } from "@/experiments/basic-morsy-urgent/canonAppendWs/types/canon-utterance";
import {
  canonVisibleTraceStagingTailPeek,
  emitMorsyUrgentCanonVisibleTrace,
} from "@/hooks/morsy-urgent-canon-visible-trace";
import {
  applyMorsyCanonLiveTranslationPaint,
  finalizeMorsyCanonTranslationPrefix,
  type MorsyCanonTranslationPrefixState,
} from "@/hooks/morsy-urgent-canon-translation-prefix";
import {
  appendTranslationChunk,
  advanceCommittedSource,
  countChunkWords,
  extractLiveTail,
  extractNewStableChunk,
  logChunkV2Telemetry,
  selectPendingStableDelta,
  splitChunkV2Pending,
  validateChunkV2Invariants,
  type ChunkV2TranslateTrigger,
} from "@/hooks/morsy-urgent-chunk-translation-v2";
import { shouldMorsyChunkV2BidiPaint } from "@/hooks/morsy-chunk-v2-bidi-render";
import { isRtlTranslationText } from "@/lib/wrap-ltr-numbers";
import {
  logChunkV2ExecuteGate,
  logChunkV2FrozenGate,
  logChunkV2RawModelResponse,
  logChunkV2Request,
  logChunkV2VisualRegression,
  nextChunkV2RequestId,
} from "@/hooks/morsy-chunk-v2-instrumentation";
import {
  buildPrefixLockPaintMeta,
  logCanonAnchoringLiveUpdate,
  nextCanonAnchoringLiveSeq,
} from "@/hooks/canon-intercall-anchoring-instrumentation";
import { applyNfHypothesisMinimalDiff } from "@/hooks/morsy-urgent-nf-dom-stable";
import {
  emitNfEntityTrace,
  nfEntityInstrumentationEnabled,
} from "@/hooks/morsy-urgent-nf-entity-instrumentation";
import {
  classifyNfTailEntity,
  createMorsyUrgentNfPresentationScratch,
  morsyUrgentNfMonotoneEntityHull,
  morsyUrgentVolatileHypothesisDomPaint,
  resetMorsyUrgentNfPresentationScratch,
  type MorsyUrgentNfPresentationScratch,
} from "@/hooks/morsy-urgent-volatile-nf-presentation";
import {
  deltaNfDomMutation,
  morsyIsolatedEnglishTranscriptOrchestrationEnabled,
  morsyIsolatedFinalRenderBufferMs,
  nfVisibleTailBeyondCommittedTokenAware,
} from "@/hooks/morsy-original-transcript-orchestration";
import type { MorsyCanonPromotionKind } from "@/hooks/morsy-isolated-semantic-visible";
import {
  monotoneVisibleCommittedBoundaryUtf16,
  morsyIsolatedSemanticPresentationEnabled,
  morsyIsolatedVisibleNfDebounceMs,
  readMorsySemanticLayoutPreferredStacked,
  stepVisibleCommittedBoundaryUtf16,
  writeMorsySemanticLayoutPreferredStacked,
} from "@/hooks/morsy-isolated-semantic-visible";
import {
  registerTrialHetznerStreamTracePlanGate,
  resetTrialHetznerStreamTraceSession,
  traceTrialHetznerCommittedPaint,
  traceTrialHetznerFinalToken,
  traceTrialHetznerNfPaint,
  traceTrialHetznerSpeakerConfirmed,
  traceTrialHetznerSpeakerPending,
  traceTrialHetznerSegmentClose,
  traceTrialHetznerWsFrame,
} from "@/hooks/trial-hetzner-stream-trace";
import {
  registerTrialHetznerSpeakerTracePlanGate,
  resetTrialHetznerSpeakerTraceSession,
  traceSpeakerChangeDetected,
  traceSpeakerConfirm,
  traceSpeakerFirstVisiblePaint,
  traceSpeakerNewRowCreated,
  traceSpeakerPendingAbandonedFlushOldRow,
  traceSpeakerPendingToken,
} from "@/hooks/trial-hetzner-speaker-transition-trace";
import {
  registerTrialHetznerMergedOriginalPlanGate,
  setupTrialHetznerMergedOriginalDom,
  syncTrialHetznerMergedOriginalFromCommittedSpan,
  syncTrialHetznerMergedOriginalFromSpans,
  trialHetznerMergedOriginalRenderEnabled,
} from "@/hooks/trial-hetzner-merged-original-render";
import {
  domAuditBeginSpeakerTransition,
  domAuditEndTransition,
  domAuditSnapshot,
  registerTrialHetznerDomAuditPlanGate,
  resetTrialHetznerDomAuditSession,
  trialHetznerDomAuditEnabled,
} from "@/hooks/trial-hetzner-dom-transition-audit";
import {
  isProvisionalSpeakerRowPending,
  registerTrialHetznerProvisionalRowPlanGate,
  resetTrialHetznerProvisionalRowSession,
  traceProvisionalConfirm,
  traceProvisionalFirstPaint,
  traceProvisionalOpen,
  traceProvisionalRollback,
  trialHetznerProvisionalRowExperimentEnabled,
  type PendingSpeakerSwitchProvisional,
} from "@/hooks/trial-hetzner-provisional-row";

/** Matches `ApiError` from api-client-react without importing (project ref .d.ts can lag). */
function getTranscriptionTokenFailureCode(err: unknown): string | undefined {
  if (!err || typeof err !== "object") return undefined;
  const e = err as { name?: string; data?: { code?: string } | null };
  if (e.name !== "ApiError") return undefined;
  const c = e.data?.code;
  return typeof c === "string" ? c : undefined;
}

function getApiErrorMessage(err: unknown): string | undefined {
  if (!err || typeof err !== "object") return undefined;
  const e = err as { name?: string; data?: { error?: string } | null };
  if (e.name !== "ApiError") return undefined;
  const msg = e.data?.error;
  return typeof msg === "string" ? msg : undefined;
}

/** Matches api-server `UNLIMITED_DAILY_CAP_MINUTES` — skip client preemption when plan is “unlimited”. */
const UNLIMITED_DAILY_CAP_MINUTES = 9000;

/** Shown when the server ends the session for daily cap (heartbeat, translate, or client PCM preemption). */
const DAILY_LIMIT_STOP_MESSAGE =
  "You have used all of your allowed minutes for today. This session has been stopped.";

/**
 * Soniox often sends a non-final hypothesis that repeats the tail already committed
 * as finals (e.g. after a question). Concatenating final + NF verbatim duplicates
 * that phrase in `liveBufferRef` and then bakes it into the transcript when NF clears.
 */
function mergeFinalWithNonFinalHypothesis(finalPart: string, nf: string): string {
  const n = nf.trim();
  if (!n) return finalPart;
  const fTrim = finalPart.trimEnd();
  if (!fTrim) return n;
  if (fTrim.endsWith(n)) return fTrim;
  const fLow = fTrim.toLowerCase();
  const nLow = n.toLowerCase();
  if (fLow.endsWith(nLow)) return fTrim;
  // NF is a case-insensitive extension of everything already in finals — use the longer hypothesis.
  if (n.startsWith(fTrim) || nLow.startsWith(fLow)) return n;
  const maxLen = Math.min(fTrim.length, n.length);
  for (let k = maxLen; k >= 1; k--) {
    if (fTrim.slice(-k) === n.slice(0, k)) return fTrim + n.slice(k);
  }
  return fTrim + n;
}

/**
 * Live (non-final) translation: if the source is still growing or stable, do not replace a longer
 * on-screen translation with a shorter API response — MT sometimes returns a partial. When the source
 * shrinks (speaker correction), allow the shorter target. Final passes always replace the cell.
 */
function shouldPreferPreviousLiveTranslation(
  prevShown: string,
  next: string,
  sourceNowCollapsed: string,
  sourceCommittedCollapsed: string,
): boolean {
  const p = prevShown.trim();
  const n = next.trim();
  if (!p || p === "…") return false;
  if (!n) return true;
  if (n.length >= p.length) return false;
  const sn = sourceNowCollapsed.trim();
  const sc = sourceCommittedCollapsed.trim();
  return sn.length >= sc.length - 2;
}

function legacyCanonSourceGrewMaterially(sourceNow: string, lastDispatchedSource: string): boolean {
  return (
    countWords(sourceNow) >= countWords(lastDispatchedSource) + 3 ||
    sourceNow.trim().length >= lastDispatchedSource.trim().length + 24
  );
}

/** Client-side mirror of server truncation heuristic for frozen-row skip decisions. */
function canonTranslationProbablyIncomplete(source: string, translated: string): boolean {
  const s = source.replace(/\s+/g, " ").trim();
  const t = translated.replace(/\s+/g, " ").trim();
  if (!s) return false;
  if (!t) return true;
  if (s.length > 80 && t.length < s.length * 0.45) return true;
  const srcWords = countWords(s);
  const outWords = countWords(t);
  if (srcWords >= 12 && outWords < srcWords * 0.52) return true;
  return false;
}

/** Legacy canon bridge live paint guard — only blocks shorter junk when source did not grow. */
function shouldRejectLegacyCanonTrialLiveTranslation(
  prevShown: string,
  next: string,
  sourceNow: string,
  lastDispatchedSource: string,
): boolean {
  if (legacyCanonSourceGrewMaterially(sourceNow, lastDispatchedSource)) {
    return false;
  }
  const prev = prevShown.trim();
  const n = next.trim();
  if (!prev || prev === "…") return false;
  if (!n) return true;
  return shouldPreferPreviousLiveTranslation(prev, n, sourceNow, lastDispatchedSource);
}

/**
 * Opt-in STT diagnostics (browser console only; may contain PHI — dev machines only).
 * `localStorage.setItem("interpreterai_stt_diag", "1")` then reload.
 * Logs: raw Soniox JSON for messages whose tokens contain a digit, plus UI snapshot after handling.
 */
function sttClientDiagEnabled(): boolean {
  try {
    return typeof localStorage !== "undefined" && localStorage.getItem("interpreterai_stt_diag") === "1";
  } catch {
    return false;
  }
}

/** Dev-only: isolated canonical transcript reconcile (console; may contain PHI). `localStorage interpreterai_morsy_canon_diag=1` or STT diag. */
function morsyIsolatedReconcileDiagEnabled(): boolean {
  try {
    return (
      sttClientDiagEnabled() ||
      (typeof localStorage !== "undefined" && localStorage.getItem("interpreterai_morsy_canon_diag") === "1")
    );
  } catch {
    return false;
  }
}

const STT_DIAG_RAW_MAX = 65536;

function logSttDiagWsRaw(evtData: unknown, tokens: SonioxToken[]): void {
  if (!sttClientDiagEnabled()) return;
  const rawAll = tokens.filter(t => !isSonioxEndpointToken(t)).map(t => t.text).join("");
  if (!/\d/.test(rawAll)) return;
  const s = typeof evtData === "string" ? evtData : String(evtData);
  console.info(
    "[stt_diag_ws_raw]",
    s.length > STT_DIAG_RAW_MAX ? `${s.slice(0, STT_DIAG_RAW_MAX)}…[truncated ${s.length} chars]` : s,
  );
}

// ── Constants ──────────────────────────────────────────────────────────────────
const TARGET_RATE         = 16000;
const FINAL_TEXT_RENDER_BUFFER_MS = 80;
/** Morsy Urgent dual-buffer: debounce stable (committed) translate triggers. */
const CANON_STABLE_TRANSLATION_DEBOUNCE_MS = 180;
/** Legacy canon bridge (Trial + paid OpenAI/Hetzner): live translate scheduling. */
/** Short back-and-forth rows ("Yeah.", "6.") must still reach translation. */
const CANON_MIN_TRANSLATION_SOURCE_CHARS = 1;
const CANON_TRIAL_LIVE_TRANSLATION_DEBOUNCE_MS = 52;
const CANON_TRIAL_LIVE_MAX_WAIT_MS = 800;
const CANON_TRIAL_LIVE_PREVIEW_WORD_STEP = 1;
const CANON_TRIAL_LIVE_PREVIEW_CHAR_STEP = 24;
/** Clean MT — tighter stable-grow gate so translation keeps pace with fast dialogue. */
const CANON_CLEAN_MT_LIVE_PREVIEW_CHAR_STEP = 8;
/** Legacy bubble-path debounce (non-canon Morsy Intercall experiment). */
const INTERCALL_LIVE_TRANSLATION_DEBOUNCE_MS = 400;
/** Morsy Urgent Intercall experiment: OpenAI-path scheduling debounce alongside {@link INTERCALL_LIVE_TRANSLATION_DEBOUNCE_MS}. */
const INTERCALL_OPENAI_LIVE_DEBOUNCE_MS = 420;
/** After Soniox &lt;end&gt;, let final-token render queue settle before binding the translate request. */
const INTERCALL_ENDPOINT_FINALIZE_GRACE_MS = 140;
/** Long pause only (6s) — matches canon STT; not every between-sentence pause. */
const SAME_SPEAKER_PAUSE_SPLIT_MS = 6000;
/** Legacy diagnostic slack label — kept in sync with stick epsilon for diag “near bottom” reads. */
const TRANSCRIPT_SCROLL_BOTTOM_SLACK_PX = 72;
/**
 * Chat / Cursor-style sticky tail: auto-follow only while the viewport is already near the bottom.
 * Used for BOTH: (a) “glued to tail” *before* transcript/translation DOM height grows, and (b) UI pin state.
 * Auto-follow depends on (a): after new text, scrollHeight grows while scrollTop is unchanged, so post-only
 * distance checks look like “not at bottom” until a pre-growth latch is used.
 *
 * 72px (not ~12): subpixel layout, mobile chrome, and prior growth routinely leave 15–50px residual
 * distance — a too-tight epsilon made live follow die mid-session while the user still looked “at bottom”.
 * Scrolling up to read still leaves hundreds of px of distance, so follow stays off until they return.
 */
const TRANSCRIPT_TAIL_STICK_EPS_PX = TRANSCRIPT_SCROLL_BOTTOM_SLACK_PX;

function transcriptScrollDistanceFromBottom(scrollEl: HTMLElement): number {
  return scrollEl.scrollHeight - scrollEl.scrollTop - scrollEl.clientHeight;
}

/** True iff the viewport is within {@link TRANSCRIPT_TAIL_STICK_EPS_PX}px of scroll bottom immediately before transcript content grows (Chat tail-follow latch). */
function transcriptScrollerGluedBeforeGrowth(scrollParent: HTMLElement | null | undefined): boolean {
  if (!scrollParent) return false;
  return transcriptScrollDistanceFromBottom(scrollParent) <= TRANSCRIPT_TAIL_STICK_EPS_PX;
}

/** RAF tail-follow coalesce: explicit `false` (reading away) dominates; otherwise OR sticky-before-growth. */
function mergeDeferTailSticky(prev: boolean | undefined, next: boolean | undefined): boolean | undefined {
  if (next === false || prev === false) return false;
  if (next === true || prev === true) return true;
  return undefined;
}

/**
 * When tail-follow latch is **explicitly true** ({@link mergeDeferTailSticky}), suppress redundant RAF scheduling if
 * committed boundary, originals DOM length, NF length, and scroller geometry are unchanged vs the last sticky RAF completion.
 */
function morsyUrgentStickyTailScrollFingerprint(snapshot: {
  visibleBoundaryUtf16: number | null;
  committedDomUtf16Len: number;
  nfUtf16Len: number;
  scrollHeight: number;
  clientHeight: number;
}): string {
  return `${snapshot.visibleBoundaryUtf16 ?? "na"}:${snapshot.committedDomUtf16Len}:${snapshot.nfUtf16Len}:${snapshot.scrollHeight}:${snapshot.clientHeight}`;
}

function peekMorsyUrgentStickyTailScrollSnapshot(args: {
  scrollParent: HTMLElement;
  bubbleState:
    | { visibleCommittedBoundary?: number }
    | null
    | undefined;
  committedSpan: HTMLSpanElement | null | undefined;
  nfSpan: HTMLSpanElement | null | undefined;
}): string {
  let boundary: number | null = null;
  if (typeof args.bubbleState?.visibleCommittedBoundary === "number") {
    boundary = args.bubbleState.visibleCommittedBoundary;
  }
  const committedLen =
    args.committedSpan?.isConnected ?? false ? (args.committedSpan?.textContent?.length ?? 0) : 0;
  const nfLen = args.nfSpan?.isConnected ?? false ? (args.nfSpan?.textContent?.length ?? 0) : 0;
  const el = args.scrollParent;
  return morsyUrgentStickyTailScrollFingerprint({
    visibleBoundaryUtf16: boundary,
    committedDomUtf16Len: committedLen,
    nfUtf16Len: nfLen,
    scrollHeight: el.scrollHeight,
    clientHeight: el.clientHeight,
  });
}

function peekCanonWsStickyTailScrollSnapshot(args: {
  scrollParent: HTMLElement;
  transcriptRoot: HTMLElement | null | undefined;
}): string {
  return morsyUrgentStickyTailScrollFingerprint({
    visibleBoundaryUtf16: null,
    committedDomUtf16Len: args.transcriptRoot?.textContent?.length ?? 0,
    nfUtf16Len: 0,
    scrollHeight: args.scrollParent.scrollHeight,
    clientHeight: args.scrollParent.clientHeight,
  });
}

/**
 * Browser console-only hard verification: logs every programmatic `scrollTop` write stack, pinned ref transitions,
 * viewport geometry on streaming + scroll/wheel/mutations, disables automatic slack / proximity re-pin.
 *
 * ```
 * localStorage.setItem("interpreterai_transcript_scroll_verify", "1")
 * reload
 * ```
 */
function transcriptScrollVerifyEnabled(): boolean {
  try {
    return typeof localStorage !== "undefined" && localStorage.getItem("interpreterai_transcript_scroll_verify") === "1";
  } catch {
    return false;
  }
}

function transcriptScrollVerifyCaptureStack(skipLines = 2, maxLines = 22): string {
  try {
    const raw = new Error().stack ?? "";
    const lines = raw.split("\n");
    return lines.slice(skipLines, skipLines + maxLines).join("\n");
  } catch {
    return "";
  }
}

function transcriptScrollVerifyReadViewport(scrollEl: HTMLElement) {
  const st = scrollEl.scrollTop;
  const sh = scrollEl.scrollHeight;
  const ch = scrollEl.clientHeight;
  let overflowAnchor = "";
  try {
    overflowAnchor = (window.getComputedStyle(scrollEl).overflowAnchor as string | undefined) ?? "";
  } catch {
    overflowAnchor = "getComputedStyle_error";
  }
  return {
    scrollTop: st,
    scrollHeight: sh,
    clientHeight: ch,
    distanceFromBottom: sh - ch - st,
    overflowAnchor,
  };
}

/** Called when scroll verify is OFF too for zero overhead — guarded inside. */
function transcriptScrollVerifyLogViewport(
  scrollEl: HTMLElement | null | undefined,
  tag: string,
  extra?: { prevScrollTop?: number },
): void {
  if (!transcriptScrollVerifyEnabled() || !scrollEl) return;
  const v = transcriptScrollVerifyReadViewport(scrollEl);
  console.warn("[scroll_verify] viewport_snapshot", {
    iso: new Date().toISOString(),
    perfMs: performance.now(),
    tag,
    ...v,
    previousScrollTop: extra?.prevScrollTop,
    scrollAnchoringHypothesisNote:
      "If distanceFromBottom changes while NO [scroll_verify] scrollTop WRITE line appears → browser/layout (scroll anchoring, flex sizing, subtree height mutations) suspect.",
  });
}

function assignTranscriptScrollerScrollTop(el: HTMLElement, value: number, label: string): void {
  const prev = el.scrollTop;
  if (transcriptScrollVerifyEnabled()) {
    console.warn("[scroll_verify] scrollTop WRITE", {
      label,
      iso: new Date().toISOString(),
      perfMs: performance.now(),
      from: prev,
      to: value,
      delta: value - prev,
      stackNote:
        "Intended single choke-point for programmatic scrollTop — if viewport moves without this, suspect anchoring/layout.",
      stackFrames: transcriptScrollVerifyCaptureStack(2, 24),
    });
    transcriptScrollVerifyLogViewport(el, `${label}:before_write`, { prevScrollTop: prev });
  }
  el.scrollTop = value;
  if (transcriptScrollVerifyEnabled()) {
    transcriptScrollVerifyLogViewport(el, `${label}:after_write`, { prevScrollTop: prev });
  }
}

/** Opt-in scroll latch diagnostics. `localStorage.setItem("interpreterai_transcript_scroll_diag","1")` then reload — console only. Reproduce: speak continuously, wheel/drag upward while pinned; inspect `[transcript_scroll_diag] heartbeat` and run `window.transcriptScrollDiagDump()`. */
function transcriptScrollDiagEnabled(): boolean {
  try {
    return typeof localStorage !== "undefined" && localStorage.getItem("interpreterai_transcript_scroll_diag") === "1";
  } catch {
    return false;
  }
}

/** Ring buffer correlating scroll applies vs latch (recent history only). */
const TRANSCRIPT_SCROLL_DIAG_SCROLL_LOG_MAX = 48;

interface TranscriptScrollDiagSample {
  t: number;
  kind: string;
  d?: number;
  pinnedBefore?: boolean;
  pinnedAfter?: boolean;
  src?: string;
}

let transcriptScrollDiagScrollLog: TranscriptScrollDiagSample[] = [];

let transcriptScrollDiagAttachOk = false;

/** Counters incremented only when {@link transcriptScrollDiagEnabled}; safe to inspect in DevTools during a session. */
let transcriptScrollDiagCounts = {
  scrollEvents: 0,
  scrollPanelsTotal: 0,
  scrollPanelsApplied: 0,
  scrollPanelsSkippedPinnedFalse: 0,
  appliedByWs: 0,
  appliedByBubble: 0,
  appliedByTranslation: 0,
  appliedByForce: 0,
};

function transcriptScrollDiagReset(): void {
  transcriptScrollDiagScrollLog = [];
  // Keep transcriptScrollDiagAttachOk: scroll listener survives doClear/start DOM churn; resetting it would false-positive H3.
  transcriptScrollDiagCounts = {
    scrollEvents: 0,
    scrollPanelsTotal: 0,
    scrollPanelsApplied: 0,
    scrollPanelsSkippedPinnedFalse: 0,
    appliedByWs: 0,
    appliedByBubble: 0,
    appliedByTranslation: 0,
    appliedByForce: 0,
  };
}

function transcriptScrollDiagPush(sample: TranscriptScrollDiagSample): void {
  if (!transcriptScrollDiagEnabled()) return;
  transcriptScrollDiagScrollLog.push(sample);
  if (transcriptScrollDiagScrollLog.length > TRANSCRIPT_SCROLL_DIAG_SCROLL_LOG_MAX) {
    transcriptScrollDiagScrollLog.splice(0, transcriptScrollDiagScrollLog.length - TRANSCRIPT_SCROLL_DIAG_SCROLL_LOG_MAX);
  }
}

function transcriptScrollDiagApplyBurstHint(): Record<string, number | string> {
  const applies = transcriptScrollDiagScrollLog.filter(r => r.kind === "scroll_panel_apply");
  if (applies.length < 2) {
    return { note: "need 2+ scroll_panel_apply rows in tail (speak continuously + pinned scroll)" };
  }
  let minDt = Infinity;
  let sumDt = 0;
  let n = 0;
  for (let i = 1; i < applies.length; i++) {
    const dt = applies[i]!.t - applies[i - 1]!.t;
    if (dt >= 0) {
      sumDt += dt;
      n += 1;
      minDt = Math.min(minDt, dt);
    }
  }
  return {
    applySamples: applies.length,
    avgMsBetweenApplies: n > 0 ? Math.round(sumDt / n) : -1,
    minMsBetweenApplies: Number.isFinite(minDt) ? Math.round(minDt) : -1,
  };
}

function transcriptScrollDiagInstallGlobalDumpHook(): void {
  if (!transcriptScrollDiagEnabled()) return;
  if (typeof window === "undefined") return;
  const w = window as unknown as { transcriptScrollDiagDump?: () => void };
  w.transcriptScrollDiagDump = () => {
    console.info("[transcript_scroll_diag] dump", {
      attachOk: transcriptScrollDiagAttachOk,
      counters: transcriptScrollDiagCounts,
      applyBurstsApprox: transcriptScrollDiagApplyBurstHint(),
      fullTailLog: [...transcriptScrollDiagScrollLog],
    });
  };
}

/** Optional: throttle summary console noise (still records ring buffer always). */
let transcriptScrollDiagLastSummaryTs = 0;

function transcriptScrollDiagMaybePeriodicSummary(nowMs = performance.now()): void {
  if (!transcriptScrollDiagEnabled()) return;
  if (nowMs - transcriptScrollDiagLastSummaryTs < 4000) return;
  transcriptScrollDiagLastSummaryTs = nowMs;
  console.info("[transcript_scroll_diag] heartbeat", {
    attachOk: transcriptScrollDiagAttachOk,
    counters: transcriptScrollDiagCounts,
    latchHint_hypothesisCompare: {
      slackPx: TRANSCRIPT_SCROLL_BOTTOM_SLACK_PX,
      H1_follow_policy:
        transcriptScrollVerifyEnabled()
          ? `[verify logs on] sticky tail only if distance≤${TRANSCRIPT_TAIL_STICK_EPS_PX}px OR Jump (same as prod)`
          : `Sticky tail only if distance-from-bottom≤${TRANSCRIPT_TAIL_STICK_EPS_PX}px — ref latch removed; scroll up ⇒ no programmatic scroll.`,
      H2_burstVsManual:
        transcriptScrollDiagCounts.scrollPanelsApplied > 0 &&
        transcriptScrollDiagCounts.scrollPanelsApplied >= transcriptScrollDiagCounts.scrollEvents
          ? "High apply rate vs listener events — check tail timestamps for programmatic scroll beating user flick (should be mitigated once follow is off)."
          : "Not dominant this interval.",
      H3_noListenerNeverTrue: transcriptScrollDiagAttachOk
        ? "Scroll listener attached (wheel no longer gates — geometry-only sticky)."
        : "BUG: scroll listener never attached — Jump + sticky snap cannot align.",
    },
    ...transcriptScrollDiagApplyBurstHint(),
    recentTail: transcriptScrollDiagScrollLog.slice(-16),
    dumpCmd: "window.transcriptScrollDiagDump()",
  });
}

type TranscriptScrollPanelSource =
  | "ws"
  | "bubble"
  | "translation"
  | "canon_ws"
  | "force"
  | "queued_final_chars"
  | "flush_queue_empty_snap_if_sticky";

function transcriptScrollDiagCountApply(src: TranscriptScrollPanelSource): void {
  transcriptScrollDiagCounts.scrollPanelsApplied++;
  switch (src) {
    case "ws":
    case "queued_final_chars":
    case "flush_queue_empty_snap_if_sticky":
      transcriptScrollDiagCounts.appliedByWs++;
      break;
    case "bubble":
      transcriptScrollDiagCounts.appliedByBubble++;
      break;
    case "translation":
      transcriptScrollDiagCounts.appliedByTranslation++;
      break;
    case "canon_ws":
      transcriptScrollDiagCounts.appliedByBubble++;
      break;
    case "force":
      transcriptScrollDiagCounts.appliedByForce++;
      break;
    default: {
      const _exhaustive: never = src;
      void _exhaustive;
    }
  }
}

/**
 * Interpreter segment orchestration modes (`useTranscription` option `segmentBehaviorMode`).
 *
 * - **`morsy-urgent-cbf`**: stabilized Soniox speaker segmentation pivot used by **all production workspace tiers**
 *   (trial OpenAI / basic[-libre|-openai] / professional / platinum / unlimited, etc.).
 * - **`morsy-intercall-isolated-experiment`**: **`planUsesCanonAppendWsStt`** plans (`morsy-urgent`, `trial-openai`, `trial-hetzner`, `basic-hetzner`) —
 *   Workspace keeps this segment mode for **translation layout** (dual stable/live spans when guards allow; `{@link morsyStableTranslationTailKillSwitchEngaged}` overrides).
 *   **Original column (Soniox-aligned):** with transcript segment guards, **`{@link morsyUrgentAppendOnlyTranscriptDomPath}`** —
 *   append-only **`lockedCommittedFinalOriginal`** +
 *   **`{@link projectCommittedOriginalsVisibleUtf16}`** (monotone **`visibleCommittedBoundary`**), verbatim NF snapshot, **`liveBufferRef = locked∥nfRaw`**;
 *   no queued committed canon, no DOM-derived finalist shadow, **`{@link reconcileCommittedTextNodeFromLockedString}`** at boundary only.
 * - **`default`**: looser segmentation for embeddings or explicit opt-out.
 */
export type SegmentBehaviorMode =
  | "default"
  | "morsy-urgent-cbf"
  | "morsy-intercall-isolated-experiment";

/** Whether WebSocket segmentation uses stabilized speaker pivot ({@link FAST_SWITCH_*}, pendingSid buffering). */
function segmentModeUsesStabilizedSonioxSpeakerPivot(mode: SegmentBehaviorMode): boolean {
  return mode === "morsy-urgent-cbf" || mode === "morsy-intercall-isolated-experiment";
}

/**
 * **Basic · Morsy Urgent only** (`segmentBehaviorMode === "morsy-intercall-isolated-experiment"`):
 * translation column uses an immutable **stable** span (final-only paint) + mutable **live** span.
 *
 * Kill switch (disables dual-span layout from this path — falls back unless Intercall checkbox remains on):
 * - Build: `VITE_KILL_MORSY_STABLE_TRANSLATION_TAIL=1` or `true`
 * - Runtime: `localStorage.setItem("interpreterai_kill_morsy_stable_translation_tail", "1")` (full reload)
 */
const LS_KILL_MORSY_STABLE_TRANSLATION_TAIL = "interpreterai_kill_morsy_stable_translation_tail";

function morsyStableTranslationTailKillSwitchEngaged(): boolean {
  try {
    const v = import.meta.env?.VITE_KILL_MORSY_STABLE_TRANSLATION_TAIL;
    if (v === "1" || v === "true") return true;
  } catch {
    /* import.meta unavailable */
  }
  try {
    const ls = typeof globalThis.localStorage !== "undefined"
      ? globalThis.localStorage.getItem(LS_KILL_MORSY_STABLE_TRANSLATION_TAIL)
      : null;
    if (ls === "1" || ls === "true") return true;
  } catch {
    /* private mode / SSR */
  }
  return false;
}

function morsyUrgentUsesStableTranslationTail(segmentMode: SegmentBehaviorMode): boolean {
  return segmentMode === "morsy-intercall-isolated-experiment" && !morsyStableTranslationTailKillSwitchEngaged();
}

/**
 * Original-column contract for Basic · Morsy Urgent sandbox: finalized transcription is locked (append-only);
 * only `{@link activeBubbleNFRef}` may visibly revise (`{@link nfVisibleTailBeyondCommitted}`).
 */
function morsyIntercallSandboxStrictOriginalFinalSeparation(segmentMode: SegmentBehaviorMode): boolean {
  return segmentMode === "morsy-intercall-isolated-experiment";
}

const FAST_SWITCH_MIN_STREAK = 2;
const FAST_SWITCH_MIN_AGE_MS = 300;
/** Basic · Morsy Urgent semantic streaming only: slower diarization pivots → fewer spurious segments. */
const MORSY_SEMANTIC_ISO_FAST_SWITCH_MIN_STREAK = 3;
const MORSY_SEMANTIC_ISO_FAST_SWITCH_MIN_AGE_MS = 520;
/** Drop “pending alternate speaker” buffer later so short A→B flicker does not steal finals as often. */
const MORSY_SEMANTIC_ISO_PENDING_FLUSH_MAX_STREAK = 5;
const EST_TOKENS_PER_CHAR = 0.25;
/** Mirrors server: gpt-4o-mini list $/token × (verified Apr 3–18 dailies sum / $50). Env extra not applied in browser. */
const OPENAI_VERIFIED_TRANSLATION_COST_TABLE_RATIO = 51.54 / 50;
const OPENAI_INPUT_COST_PER_TOKEN = 0.00000015 * OPENAI_VERIFIED_TRANSLATION_COST_TABLE_RATIO;
const OPENAI_OUTPUT_COST_PER_TOKEN = 0.00000060 * OPENAI_VERIFIED_TRANSLATION_COST_TABLE_RATIO;
// Segments close on stabilized speaker_id change (see effectiveSpeakersForTokenBoundaries + ws.onmessage).
// ── Speaker color palette ──────────────────────────────────────────────────────
// Slot numbers start at 1. Index = slot - 1.
const MAX_SPEAKERS = 3;
const SPEAKER_COLORS = [
  // slot 1 — Blue
  "inline-flex items-center px-2 py-0.5 rounded-md text-[10px] font-semibold bg-blue-50 text-blue-600 border border-blue-100 mb-1",
  // slot 2 — Green
  "inline-flex items-center px-2 py-0.5 rounded-md text-[10px] font-semibold bg-green-50 text-green-600 border border-green-100 mb-1",
  // slot 3 — Orange
  "inline-flex items-center px-2 py-0.5 rounded-md text-[10px] font-semibold bg-orange-50 text-orange-600 border border-orange-100 mb-1",
] as const;

// ── DOM class names ────────────────────────────────────────────────────────────
const CLS = {
  row:         "group relative grid grid-cols-2 gap-6 mb-3 rounded-lg hover:bg-muted/20 px-2 py-1.5 -mx-2 transition-colors",
  colOrig:     "min-w-0",
  colTrans:    "min-w-0",
  textRow:     "flex items-start gap-1",
  // font-size is controlled via --ts-font-size CSS variable (set by workspace)
  textLive:    "ts-text leading-relaxed text-muted-foreground/70 italic flex-1 min-w-0",
  textFin:     "ts-text ts-original leading-relaxed flex-1 min-w-0",
  /** Non-final / live hypothesis tail — render with normal style (no grey preview). */
  nf:          "",
  transText:   "ts-text ts-translation leading-relaxed flex-1 min-w-0",
  transPend:   "ts-text ts-translation leading-relaxed flex-1 min-w-0",
  transDisabled: "ts-text ts-translation text-muted-foreground/55 flex-1 min-w-0 text-[0.92em] leading-snug",
} as const;

/** Basic · Morsy Urgent isolated semantic stream: stacked original/translation (opt-in layout). */
const CLS_ROW_SEMANTIC_STACK =
  "group relative grid grid-cols-1 gap-y-5 gap-x-0 mb-3 rounded-lg hover:bg-muted/20 px-2 py-1.5 -mx-2 transition-colors";

const TRANSLATION_OFF_PLACEHOLDER =
  "Translation is turned off. Enable it to see live translations here.";

// ── Soniox real-time types ───────────────────────────────────────────────────
interface SonioxToken {
  text:      string;
  is_final:  boolean;
  speaker?:  number | string;
  language?: string;
}

/** Soniox semantic endpoint token (requires `enable_endpoint_detection` in start config). */
function isSonioxEndpointToken(t: SonioxToken): boolean {
  return t.text.trim().toLowerCase() === "<end>";
}

interface SonioxMessage {
  tokens?:        SonioxToken[];
  finished?:      boolean;
  /** Legacy / alternate error shapes from Soniox */
  error?:         string;
  error_message?: string;
  error_code?:    number;
  error_type?:    string;
  request_id?:    string;
  code?:          number;
  message?:       string;
}

/** Map realtime STT WS errors to user-facing text (no vendor/env names in production). */
function sonioxWebSocketErrorForUser(msg: SonioxMessage): string {
  const prod = import.meta.env.PROD;
  const type = (msg.error_type ?? "").trim().toLowerCase();
  const code = msg.error_code ?? msg.code;
  const raw =
    (typeof msg.error_message === "string" && msg.error_message.trim()) ||
    (typeof msg.error === "string" && msg.error.trim()) ||
    (typeof msg.message === "string" && msg.message.trim()) ||
    "";
  const req = typeof msg.request_id === "string" && msg.request_id.trim() ? msg.request_id.trim() : null;
  const refSuffix = req ? ` Ref: ${req}` : "";

  if (type === "service_unavailable" || code === 503) {
    if (prod) {
      return `Speech recognition paused — the service is temporarily busy or the session hit a limit. Stop and start a new session to continue.${refSuffix}`;
    }
    const m = raw.match(/\(code\s+(\d+)\)/i);
    const codeHint = m?.[1] ? ` (code ${m[1]})` : "";
    return `Speech recognition paused — service overloaded or session limit${codeHint}. Stop and start a new session to continue.${refSuffix}`;
  }
  if (type === "invalid_request" || code === 400) {
    const detail = prod ? "invalid request" : raw || "invalid request";
    return `Speech recognition could not start (${detail}).${refSuffix}`;
  }
  if (type === "unauthenticated" || code === 401) {
    return prod
      ? "Speech recognition could not authenticate. Stop and start a new session, or contact support."
      : "Speech recognition auth failed — check STT API key on the API server.";
  }
  if (type === "permission_denied" || code === 403) {
    return prod
      ? "Speech recognition access denied — check your plan limits or start a new session."
      : "Speech recognition access denied — check account limits or API key.";
  }
  if (type === "rate_limited" || code === 429) {
    return "Speech recognition rate limited — wait a moment and start a new session.";
  }
  if (/upstream/i.test(raw)) {
    return `Speech recognition service unavailable — try stopping and starting again.${refSuffix}`;
  }
  if (raw) {
    if (prod) {
      return "Speech recognition error. Stop and start a new session.";
    }
    return code != null && Number.isFinite(Number(code)) ? `${raw} (${code})` : raw;
  }
  return code != null && Number.isFinite(Number(code))
    ? `Speech recognition error (${code}). Stop and start a new session.`
    : "Speech recognition error. Stop and start a new session.";
}

// ── Speaker normalization (temporal-LRU pool) ──────────────────────────────────
// Soniox returns `speaker` as a string (e.g. "1"); older responses used numbers.
const _speakerMap  = new Map<string, number>();
const _slotLastMs  = new Map<number, number>();
let   _slotCount   = 0;

function resetSpeakerMap() { _speakerMap.clear(); _slotLastMs.clear(); _slotCount = 0; }

function speakerKey(rawId: number | string | undefined): string | undefined {
  if (rawId === undefined || rawId === null) return undefined;
  return String(rawId);
}

function normalizeSpeaker(rawId: number | string | undefined): { label: string; slot: number } {
  const key = speakerKey(rawId);
  if (key === undefined) return { label: "", slot: 0 };
  if (_speakerMap.has(key)) {
    const slot = _speakerMap.get(key)!;
    _slotLastMs.set(slot, Date.now());
    return { label: `Speaker ${slot}`, slot };
  }
  if (_slotCount < MAX_SPEAKERS) {
    _slotCount++;
    _speakerMap.set(key, _slotCount);
    _slotLastMs.set(_slotCount, Date.now());
    return { label: `Speaker ${_slotCount}`, slot: _slotCount };
  }
  let lruSlot = 1, lruMs = _slotLastMs.get(1) ?? 0;
  for (let s = 2; s <= _slotCount; s++) {
    const t = _slotLastMs.get(s) ?? 0;
    if (t < lruMs) { lruMs = t; lruSlot = s; }
  }
  _speakerMap.set(key, lruSlot);
  _slotLastMs.set(lruSlot, Date.now());
  return { label: `Speaker ${lruSlot}`, slot: lruSlot };
}

function sameSpeaker(a: unknown, b: unknown): boolean {
  if (a === undefined || a === null) return b === undefined || b === null;
  if (b === undefined || b === null) return false;
  return String(a) === String(b);
}

/** One contiguous span of forward-filled speaker id. */
type _SpeakerRun = { start: number; end: number; sp: string };

function _coalesceAdjacentSpeakerRuns(runs: _SpeakerRun[]): _SpeakerRun[] {
  const out: _SpeakerRun[] = [];
  for (const r of runs) {
    const last = out[out.length - 1];
    if (last && last.sp === r.sp) last.end = r.end;
    else out.push({ start: r.start, end: r.end, sp: r.sp });
  }
  return out;
}

function _runsFromForwardSpeakers(forward: (string | undefined)[]): _SpeakerRun[] {
  const runs: _SpeakerRun[] = [];
  let i = 0;
  const n = forward.length;
  while (i < n) {
    while (i < n && forward[i] === undefined) i++;
    if (i >= n) break;
    const sp = forward[i]!;
    const start = i;
    while (i < n && forward[i] === sp) i++;
    runs.push({ start, end: i, sp });
  }
  return runs;
}

/**
 * Soniox diarization often assigns a different speaker_id for a handful of tokens during fast
 * code-switching or overlap noise. That used to open a new segment per flicker. Collapse *short*
 * runs sandwiched between the same speaker (A→B→A), tiny leading runs, and tiny trailing runs so
 * boundaries match stable speaker changes only — same rule as “real” speaker, fewer spurious rows.
 */
function effectiveSpeakersForTokenBoundaries(tokens: SonioxToken[]): (string | undefined)[] {
  const n = tokens.length;
  if (n === 0) return [];
  const forward: (string | undefined)[] = new Array(n).fill(undefined);
  let carry: string | undefined;
  for (let i = 0; i < n; i++) {
    const sp = tokens[i]!.speaker;
    if (sp !== undefined && sp !== null) carry = String(sp);
    forward[i] = carry;
  }
  let runs = _runsFromForwardSpeakers(forward);
  const runChars = (r: _SpeakerRun): number => {
    let c = 0;
    for (let i = r.start; i < r.end; i++) c += (tokens[i]!.text ?? "").length;
    return c;
  };
  const isEphemeralRun = (r: _SpeakerRun): boolean => {
    const tokLen = r.end - r.start;
    const chars = runChars(r);
    return tokLen < 3 && chars < 28;
  };
  for (let pass = 0; pass < 4; pass++) {
    let changed = false;
    for (let k = 0; k < runs.length; k++) {
      const r = runs[k]!;
      if (!isEphemeralRun(r)) continue;
      if (k > 0 && k < runs.length - 1) {
        const prev = runs[k - 1]!;
        const next = runs[k + 1]!;
        if (prev.sp === next.sp && r.sp !== prev.sp) {
          r.sp = prev.sp;
          changed = true;
        }
      } else if (k === 0 && runs.length > 1) {
        const next = runs[1]!;
        if (r.sp !== next.sp) {
          r.sp = next.sp;
          changed = true;
        }
      } else if (k === runs.length - 1 && k > 0) {
        const prev = runs[k - 1]!;
        if (r.sp !== prev.sp) {
          r.sp = prev.sp;
          changed = true;
        }
      }
    }
    runs = _coalesceAdjacentSpeakerRuns(runs);
    if (!changed) break;
  }
  const out: (string | undefined)[] = new Array(n).fill(undefined);
  for (const r of runs) {
    for (let i = r.start; i < r.end; i++) out[i] = r.sp;
  }
  return out;
}

// ── Language-pair helpers ──────────────────────────────────────────────────────
// Compare two BCP-47 codes loosely (e.g. "zh-CN" matches "zh").
function matchesLang(detected: string, selected: string): boolean {
  const d = detected.toLowerCase();
  const s = selected.toLowerCase();
  return d === s || d.split("-")[0] === s.split("-")[0];
}

// ── Multi-script Unicode validation ───────────────────────────────────────────
// Soniox occasionally misidentifies spoken language — especially for short or
// accented segments. We cross-validate its language tag against the dominant
// Unicode script of the actual transcribed text, then override only when the
// evidence is strong (≥ 60 % of meaningful script characters) and the correct
// language is present in the user's selected pair.
//
// Works for every language pair, not just Arabic ↔ English.
//
// Applied at TWO points in the pipeline:
//   1. When Soniox reports a language tag on any token  (detection-time fix)
//   2. Inside dispatchTranslation before the API call   (dispatch-time guard)

// Each entry groups one or more Unicode ranges under a canonical script name
// and lists the BCP-47 base codes that primarily use that script.
const UNICODE_SCRIPTS: {
  name:   string;
  ranges: [number, number][];
  langs:  string[];
}[] = [
  // Latin — basic block + full extended Latin block
  {
    name:   "Latin",
    ranges: [[0x0041, 0x007A], [0x00C0, 0x024F]],
    langs:  ["en","fr","de","es","pt","it","nl","pl","cs","ro","tr",
             "vi","id","ms","hu","sv","da","nb","fi","hr","sk","sl",
             "et","lv","lt","ga","cy","eu","ca","gl","af","sw","so","tl"],
  },
  // Arabic / Persian / Urdu — all use the Arabic script block
  {
    name:   "Arabic",
    ranges: [[0x0600, 0x06FF]],
    langs:  ["ar","fa","ur"],
  },
  // Hebrew
  {
    name:   "Hebrew",
    ranges: [[0x0590, 0x05FF]],
    langs:  ["he"],
  },
  // Greek
  {
    name:   "Greek",
    ranges: [[0x0370, 0x03FF]],
    langs:  ["el"],
  },
  // Cyrillic — Russian, Ukrainian, Bulgarian, Serbian, Macedonian
  {
    name:   "Cyrillic",
    ranges: [[0x0400, 0x04FF]],
    langs:  ["ru","uk","bg","sr","mk","be","kk","ky","mn"],
  },
  // Devanagari — Hindi, Marathi, Nepali
  {
    name:   "Devanagari",
    ranges: [[0x0900, 0x097F]],
    langs:  ["hi","mr","ne"],
  },
  // Thai
  {
    name:   "Thai",
    ranges: [[0x0E00, 0x0E7F]],
    langs:  ["th"],
  },
  // Georgian
  {
    name:   "Georgian",
    ranges: [[0x10A0, 0x10FF]],
    langs:  ["ka"],
  },
  // Armenian
  {
    name:   "Armenian",
    ranges: [[0x0530, 0x058F]],
    langs:  ["hy"],
  },
  // Hangul (Korean syllables + jamo)
  {
    name:   "Hangul",
    ranges: [[0x1100, 0x11FF], [0xAC00, 0xD7AF]],
    langs:  ["ko"],
  },
  // CJK Unified Ideographs — shared by Chinese and Japanese
  {
    name:   "CJK",
    ranges: [[0x4E00, 0x9FFF], [0x3400, 0x4DBF], [0xF900, 0xFAFF]],
    langs:  ["zh","ja"],
  },
  // Hiragana — uniquely Japanese
  {
    name:   "Hiragana",
    ranges: [[0x3040, 0x309F]],
    langs:  ["ja"],
  },
  // Katakana — uniquely Japanese
  {
    name:   "Katakana",
    ranges: [[0x30A0, 0x30FF]],
    langs:  ["ja"],
  },
  // Gujarati
  {
    name:   "Gujarati",
    ranges: [[0x0A80, 0x0AFF]],
    langs:  ["gu"],
  },
  // Bengali
  {
    name:   "Bengali",
    ranges: [[0x0980, 0x09FF]],
    langs:  ["bn"],
  },
  // Tamil
  {
    name:   "Tamil",
    ranges: [[0x0B80, 0x0BFF]],
    langs:  ["ta"],
  },
  // Telugu
  {
    name:   "Telugu",
    ranges: [[0x0C00, 0x0C7F]],
    langs:  ["te"],
  },
  // Kannada
  {
    name:   "Kannada",
    ranges: [[0x0C80, 0x0CFF]],
    langs:  ["kn"],
  },
  // Malayalam
  {
    name:   "Malayalam",
    ranges: [[0x0D00, 0x0D7F]],
    langs:  ["ml"],
  },
];

function scriptEntryLangs(scriptName: string): string[] {
  return UNICODE_SCRIPTS.find((s) => s.name === scriptName)?.langs ?? [];
}

/** BCP-47 bases using Latin script — shared polish with English/Portuguese/Spanish (any en↔X pair). */
const LATIN_SCRIPT_TARGET_LANGS = new Set(scriptEntryLangs("Latin"));
/** ar, fa, ur */
const ARABIC_SCRIPT_TARGET_LANGS = new Set(scriptEntryLangs("Arabic"));
const CYRILLIC_SCRIPT_TARGET_LANGS = new Set(scriptEntryLangs("Cyrillic"));
const HEBREW_SCRIPT_TARGET_LANGS = new Set(scriptEntryLangs("Hebrew"));
const GREEK_SCRIPT_TARGET_LANGS = new Set(scriptEntryLangs("Greek"));
const HANGUL_TARGET_LANG_BASES = new Set(scriptEntryLangs("Hangul"));
/** zh + ja (ideographic/kana output). */
const CJK_TARGET_LANG_BASES = new Set<string>([
  ...scriptEntryLangs("CJK"),
  ...scriptEntryLangs("Hiragana"),
  ...scriptEntryLangs("Katakana"),
]);

/**
 * THE FINAL BOSS — the one canonical InterpreterAI release (no other “final boss”; earlier baseline is `legacy-final-boss`).
 * Rollback: `git checkout final-boss`. Older pipeline snapshot: `git checkout legacy-final-boss` (superseded; had transcript phrase rewrites).
 * Original column: exact ASR mirror — no client-side rephrasing or “similar meaning” fixes.
 * Translation: live debounce + per-bubble abort; speaker-change full final;
 * finals: adjacent *paraphrase* merge only (verbatim repeats preserved) + script-family polish (all targets).
 * Segments: stabilized Soniox speaker ids (fewer spurious rows on fast bilingual turns).
 * Direction: snapSourceLanguageToPair + targetOppositeInPair (target is always the other selected language).
 */

// Returns true when `lang` (BCP-47, e.g. "zh-CN") is listed in `langs`.
// Matching is base-code prefix: "zh-CN" matches "zh".
function scriptSupportsLang(langs: string[], lang: string): boolean {
  const base = lang.split("-")[0]!.toLowerCase();
  return langs.some(l => l === base || base.startsWith(l) || l.startsWith(base));
}

// Detects the dominant Unicode script in `text`.
// Returns { name, langs } for the script if it is dominant (≥ 60 % of all
// meaningful script characters), or null if the text is too short / too mixed
// to draw a confident conclusion.
function detectDominantScript(
  text: string,
): { name: string; langs: string[] } | null {
  // Strip whitespace, digits, and common punctuation — count only script chars.
  const stripped = text.replace(/[\s\d!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~\u200B-\u200F\u2000-\u206F]/g, "");
  if (stripped.length < 4) return null;

  // Accumulate character counts per script (by name, merging multi-range scripts).
  const counts = new Map<string, { count: number; langs: string[] }>();
  for (let i = 0; i < stripped.length; ) {
    const cp = stripped.codePointAt(i)!;
    // Advance past surrogate pairs for supplementary chars.
    i += cp > 0xFFFF ? 2 : 1;

    for (const script of UNICODE_SCRIPTS) {
      let matched = false;
      for (const [lo, hi] of script.ranges) {
        if (cp >= lo && cp <= hi) { matched = true; break; }
      }
      if (matched) {
        const cur = counts.get(script.name);
        if (cur) {
          cur.count += 1;
        } else {
          counts.set(script.name, { count: 1, langs: script.langs });
        }
        break; // each code point belongs to at most one script
      }
    }
  }

  if (counts.size === 0) return null;

  // Find the script with the highest count and compute total.
  let dominant: { name: string; count: number; langs: string[] } | null = null;
  let total = 0;
  for (const [name, { count, langs }] of counts) {
    total += count;
    if (!dominant || count > dominant.count) {
      dominant = { name, count, langs };
    }
  }

  // Require ≥ 60 % dominance — below that the text is too mixed to be certain.
  if (!dominant || dominant.count / total < 0.60) return null;

  return { name: dominant.name, langs: dominant.langs };
}

/** Lightweight Somali cue for Latin/Latin pairs (Soniox has no native `so` STT — often tags `sw` or `en`). */
function looksLikeSomali(text: string): boolean {
  const t = text.trim().toLowerCase();
  if (t.length < 2) return false;
  if (
    /\b(waxaan|waxaad|waxay|mahadsanid|nabadgelyo|nabad\s*gelyo|salaan|salaam|waad\s*mahadsantahay|aad\s*baa|ayuu|ayay|tahay|waan|maalin|wanagsan|wanaagsan|fiican|maya|haa|waa|baa|fadlan|turjumaan|turjubaan|soomaali|af\s*soomaali|sidee|caafimaad|dawlada|codsiga|waan\s*fahmay|ma\s*fahmin)\b/u.test(
      t,
    )
  ) {
    return true;
  }
  const words = t.split(/\s+/).filter((w) => w.length >= 2);
  if (words.length < 2) return false;
  let cues = 0;
  for (const w of words) {
    if (/aa|oo|ee|uu/.test(w)) cues += 1;
    if (/^(wax|ma|ay|uu|iyo|ka|ku|la|so|na|ee|oo)$/.test(w)) cues += 1;
  }
  return cues >= 2;
}

function pairIncludesSomali(pair: { a: string; b: string }): boolean {
  return (
    pair.a.split("-")[0]!.toLowerCase() === "so" ||
    pair.b.split("-")[0]!.toLowerCase() === "so"
  );
}

function somaliPairMember(pair: { a: string; b: string }): string | null {
  if (pair.a.split("-")[0]!.toLowerCase() === "so") return pair.a;
  if (pair.b.split("-")[0]!.toLowerCase() === "so") return pair.b;
  return null;
}

// Cross-validates Soniox's language tag against the dominant Unicode script of
// the token text.  Only overrides when:
//   1. The dominant script is detected with ≥ 60 % confidence.
//   2. Soniox's tag does NOT use that script.
//   3. Exactly one side of the user's selected pair uses that script.
// Returns the corrected BCP-47 code, or sonioxLang unchanged if no override.
function validateLangByScript(
  sonioxLang: string,
  tokenText:  string,
  pair:       { a: string; b: string },
): string {
  const dominant = detectDominantScript(tokenText);
  if (!dominant) return sonioxLang; // too short / too mixed — trust Soniox

  // If Soniox already agrees with the dominant script, nothing to fix.
  if (scriptSupportsLang(dominant.langs, sonioxLang)) {
    if (pairIncludesSomali(pair) && looksLikeSomali(tokenText)) {
      const soMember = somaliPairMember(pair);
      if (soMember) return soMember;
    }
    return sonioxLang;
  }

  // Soniox disagrees with the dominant script.
  // Find which side of the pair uses the detected script.
  const aFits = scriptSupportsLang(dominant.langs, pair.a);
  const bFits = scriptSupportsLang(dominant.langs, pair.b);

  // Override only when exactly one side of the pair matches — unambiguous.
  if (aFits && !bFits) return pair.a;
  if (bFits && !aFits) return pair.b;

  // Latin/Latin pairs (e.g. en↔so): disambiguate Somali from English when possible.
  if (aFits && bFits && pairIncludesSomali(pair) && looksLikeSomali(tokenText)) {
    const soMember = somaliPairMember(pair);
    if (soMember) return soMember;
  }

  // Both or neither pair language uses this script — cannot safely override.
  return sonioxLang;
}

/** If `code` matches exactly one side of the pair, return that member's tag; otherwise null. */
function uniquePairMemberForLang(code: string, pair: { a: string; b: string }): string | null {
  const ma = matchesLang(code, pair.a);
  const mb = matchesLang(code, pair.b);
  if (ma && !mb) return pair.a;
  if (mb && !ma) return pair.b;
  const proxy = workspacePairMemberForSonioxHint(code, pair);
  if (proxy) return proxy;
  return null;
}

/**
 * Map any detected/locked tag onto exactly one of the user's two languages so src/tgt are never wrong-way.
 * Fixes Latin/Latin pairs (e.g. en↔es) when Soniox tags the wrong language but later tokens are correct.
 */
function snapSourceLanguageToPair(
  candidate: string,
  sonioxHint: string,
  text: string,
  pair: { a: string; b: string },
): string {
  // Prefer live Soniox (validated) over segment lock so a wrong first-token lock does not force tgt = same language.
  const vSon = validateLangByScript(sonioxHint, text, pair);
  const uSon = uniquePairMemberForLang(vSon, pair);
  if (uSon !== null) return uSon;
  const vCand = validateLangByScript(candidate, text, pair);
  const uCand = uniquePairMemberForLang(vCand, pair);
  if (uCand !== null) return uCand;
  const uRaw = uniquePairMemberForLang(sonioxHint, pair);
  if (uRaw !== null) return uRaw;
  const ba = pair.a.split("-")[0]!.toLowerCase();
  const bb = pair.b.split("-")[0]!.toLowerCase();
  const bs = sonioxHint.split("-")[0]!.toLowerCase();
  if (bs === ba && bs !== bb) return pair.a;
  if (bs === bb && bs !== ba) return pair.b;
  if (pairIncludesSomali(pair) && looksLikeSomali(text)) {
    const soMember = somaliPairMember(pair);
    if (soMember) return soMember;
  }
  // Script-unique pair member beats UI slot A (ar↔en must behave like en↔ar).
  const dominant = detectDominantScript(text);
  if (dominant) {
    const aFits = scriptSupportsLang(dominant.langs, pair.a);
    const bFits = scriptSupportsLang(dominant.langs, pair.b);
    if (aFits && !bFits) return pair.a;
    if (bFits && !aFits) return pair.b;
  }
  // Last resort: stable Soniox order primary — never privilege whichever language is in UI slot A.
  return stableSonioxBilingualOrder(pair).a;
}

/** Always the other pair member — translation column must never stay in the spoken language. */
function targetOppositeInPair(sourceMember: string, pair: { a: string; b: string }): string {
  if (matchesLang(sourceMember, pair.a) && !matchesLang(sourceMember, pair.b)) return pair.b;
  if (matchesLang(sourceMember, pair.b) && !matchesLang(sourceMember, pair.a)) return pair.a;
  return matchesLang(sourceMember, pair.a) ? pair.b : pair.a;
}

/** True when output's dominant script does not match the requested target language. */
function dominantScriptSupportsTargetLang(text: string, targetLang: string): boolean {
  const t = text.trim();
  if (!t) return true;
  const dominant = detectDominantScript(t);
  if (!dominant) return true;
  return scriptSupportsLang(dominant.langs, targetLang);
}

/**
 * Morsy canon: translation must be the opposite pair language — not a source echo or wrong script.
 */
function morsyCanonTranslationViolatesOppositeContract(
  source: string,
  translated: string,
  targetLang: string,
): boolean {
  const tr = translated.trim();
  if (!tr) return false;
  if (looksLikeUntranslatedCopy(source, tr)) return true;
  if (!dominantScriptSupportsTargetLang(tr, targetLang)) return true;
  return false;
}

/**
 * Morsy Basic Urgent: segment is outside chosen A↔B — passthrough original in translation column.
 */
function morsyCanonThirdLanguagePassthrough(
  text: string,
  sonioxHint: string,
  pair: { a: string; b: string },
): boolean {
  const t = text.trim();
  if (t.length < 3) return false;

  const sonioxInPair =
    sonioxHintCorrespondsToWorkspaceLang(sonioxHint, pair.a) ||
    sonioxHintCorrespondsToWorkspaceLang(sonioxHint, pair.b) ||
    (pairIncludesSomali(pair) && looksLikeSomali(t));
  const sonioxBase = sonioxHint.split("-")[0]!.toLowerCase();
  const dominant = detectDominantScript(t);

  if (!sonioxInPair && sonioxBase.length >= 2) {
    if (!dominant || scriptSupportsLang(dominant.langs, sonioxBase)) {
      return true;
    }
  }

  if (!dominant) return false;

  const aFits = scriptSupportsLang(dominant.langs, pair.a);
  const bFits = scriptSupportsLang(dominant.langs, pair.b);
  if (aFits && !bFits) return false;
  if (bFits && !aFits) return false;
  if (!aFits && !bFits) return true;
  if (!sonioxInPair) return true;
  return false;
}

type FetchTranslationOpts = Parameters<typeof fetchTranslation>[4];

/**
 * Frozen-row acceptance — Chunk V2 parity: paint any non-empty API result unless a long
 * segment is clearly an untranslated echo (short numerals / "Yeah." may match source).
 */
function morsyCanonFrozenTranslationAcceptable(
  source: string,
  translated: string,
  _targetLang: string,
): boolean {
  const tr = translated.trim();
  if (!tr) return false;
  const s = source.trim();
  if (s.length >= 16 && looksLikeUntranslatedCopy(s, tr)) return false;
  return true;
}

/** Serial frozen fetches with retries — matches Chunk V2 reliability under fast dialogue. */
async function fetchMorsyCanonFrozenRowTranslation(
  sourceText: string,
  sourceLang: string,
  targetLang: string,
  reportConfig: (m: string) => void,
  fetchOpts: FetchTranslationOpts,
): Promise<Awaited<ReturnType<typeof fetchTranslation>>> {
  const sourceNorm = sourceText.trim();
  let lastResult: Awaited<ReturnType<typeof fetchTranslation>> = {
    text: "",
    replaceStreamColumn: false,
  };

  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt > 0) await new Promise<void>(res => setTimeout(res, 350 * attempt));
    const tr = await fetchTranslation(sourceNorm, sourceLang, targetLang, reportConfig, fetchOpts);
    lastResult = tr;
    if (tr.dailyLimitReached) return tr;
    const text = tr.text.trim();
    if (text && morsyCanonFrozenTranslationAcceptable(sourceNorm, text, targetLang)) {
      return tr;
    }
    if (text) {
      const trFlip = await fetchTranslation(sourceNorm, targetLang, sourceLang, reportConfig, fetchOpts);
      lastResult = trFlip;
      if (trFlip.dailyLimitReached) return trFlip;
      const flipText = trFlip.text.trim();
      if (flipText && morsyCanonFrozenTranslationAcceptable(sourceNorm, flipText, targetLang)) {
        return trFlip;
      }
    }
  }

  return lastResult;
}

/** Live interim fetches — strict opposite-language contract (final rows use {@link fetchMorsyCanonFrozenRowTranslation}). */
async function fetchMorsyCanonOppositeTranslation(
  sourceText: string,
  sourceLang: string,
  targetLang: string,
  reportConfig: (m: string) => void,
  fetchOpts: FetchTranslationOpts,
): Promise<Awaited<ReturnType<typeof fetchTranslation>>> {
  const sourceNorm = sourceText.trim();
  let lastResult: Awaited<ReturnType<typeof fetchTranslation>> = {
    text: "",
    replaceStreamColumn: false,
  };

  for (let attempt = 0; attempt < 2; attempt++) {
    const tr = await fetchTranslation(sourceNorm, sourceLang, targetLang, reportConfig, fetchOpts);
    lastResult = tr;
    if (tr.dailyLimitReached) return tr;
    const text = tr.text.trim();
    if (text && !morsyCanonTranslationViolatesOppositeContract(sourceNorm, text, targetLang)) {
      return tr;
    }
    if (text) {
      const trFlip = await fetchTranslation(sourceNorm, targetLang, sourceLang, reportConfig, fetchOpts);
      lastResult = trFlip;
      if (trFlip.dailyLimitReached) return trFlip;
      const flipText = trFlip.text.trim();
      if (flipText && !morsyCanonTranslationViolatesOppositeContract(sourceNorm, flipText, targetLang)) {
        return trFlip;
      }
    }
    if (attempt === 0) await new Promise<void>(res => setTimeout(res, 450));
  }

  return lastResult;
}

/** Canon row freeze: pick pair member A or B from Soniox tag + text evidence. */
function resolveSourceLangForCanon(
  text: string,
  sonioxHint: string,
  pair: { a: string; b: string },
): string {
  if (pairIncludesSomali(pair) && looksLikeSomali(text)) {
    const soMember = somaliPairMember(pair);
    if (soMember) return soMember;
  }
  const majorityHint = majoritySourceFromFirstWords(text, sonioxHint, pair);
  const validatedSoniox = validateLangByScript(sonioxHint, text, pair);
  const uniqueFromValidated = uniquePairMemberForLang(validatedSoniox, pair);
  const uniqueFromRaw = uniquePairMemberForLang(sonioxHint, pair);
  if (majorityHint ?? uniqueFromValidated ?? uniqueFromRaw) {
    return (majorityHint ?? uniqueFromValidated ?? uniqueFromRaw)!;
  }
  const dominant = detectDominantScript(text);
  if (dominant) {
    const aFits = scriptSupportsLang(dominant.langs, pair.a);
    const bFits = scriptSupportsLang(dominant.langs, pair.b);
    if (aFits && !bFits) return pair.a;
    if (bFits && !aFits) return pair.b;
  }
  return stableSonioxBilingualOrder(pair).a;
}

/**
 * First-words majority hint:
 * inspect the first 3 words and use a 2-of-3 majority to choose source language.
 * Returns null when no clear majority is available.
 */
function majoritySourceFromFirstWords(
  text: string,
  sonioxHint: string,
  pair: { a: string; b: string },
): string | null {
  const words = text
    .trim()
    .split(/\s+/)
    .map(w => w.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ""))
    .filter(Boolean)
    .slice(0, 3);
  if (words.length < 3) return null;

  let aVotes = 0;
  let bVotes = 0;
  for (const w of words) {
    const vw = validateLangByScript(sonioxHint, w, pair);
    const u = uniquePairMemberForLang(vw, pair) ?? uniquePairMemberForLang(sonioxHint, pair);
    if (!u) continue;
    if (matchesLang(u, pair.a) && !matchesLang(u, pair.b)) aVotes += 1;
    else if (matchesLang(u, pair.b) && !matchesLang(u, pair.a)) bVotes += 1;
  }
  if (aVotes >= 2 && aVotes > bVotes) return pair.a;
  if (bVotes >= 2 && bVotes > aVotes) return pair.b;
  return null;
}

// ── Translation fetch ──────────────────────────────────────────────────────────
// sourceLang: BCP-47 code auto-detected by Soniox (e.g. "en", "ar", "fr").
// targetLang: BCP-47 code resolved from the language pair (always the opposite).
//
// Primary: POST /api/transcription/translate (OpenAI or LibreTranslate on API server per plan).
// On primary API failure we now skip that update (no public fallback) to avoid
// mixed-language corruption during live interpreter use.
//
// Retry policy (primary only):
//   • Network errors / timeouts  → retry up to MAX_ATTEMPTS with back-off
//   • HTTP 5xx / 429             → retry up to MAX_ATTEMPTS with back-off
//   • HTTP 401 / 403             → try public fallback before surfacing error (except daily limit → hard stop)
//   • Other 4xx                  → no retry (bad request)
//   • Fatal 503 codes            → try public fallback before surfacing error
type TranslationEngineHint = "libre" | "openai" | "passthrough";

type PrimaryTranslationResult =
  | { outcome: "ok"; text: string; appliedGlossaryTerms?: string[]; translationEngine?: TranslationEngineHint }
  | { outcome: "daily_limit"; message: string }
  | { outcome: "try_fallback"; userMessage?: string };

type TranslateApiOptions = {
  streamingDelta?: boolean;
  /** Server adds final-segment correction instructions (full utterance after finalize). */
  isFinal?: boolean;
  /** Abort stops this request (superseded live translate or segment teardown). */
  signal?: AbortSignal;
  /** Open recording session id — required server-side for Hetzner routing (must match admin manual core pin). */
  sessionId?: number;
  /** Client correlation for duplicate-account / segment-boundary diagnostics (OpenAI-path guards); server ignores if unused. */
  segmentId?: string;
  clientSeq?: number;
  /** Correlate direction traces across dispatch → fetch → paint */
  directionTraceId?: string;
  /**
   * When API has BASIC_MORSY_OPENAI_EXPERIMENT=1, forces OpenAI /translate path (skips Libre/Hetzner).
   * Sent only when the workspace loads Morsy Urgent (`planType` morsy-urgent) and the Intercall lab toggle is on.
   */
  experimentalBasicMorsyOpenAiOnly?: boolean;
  /**
   * Basic · Morsy Urgent + Intercall lab: asks API to inject LIVE-only embedded-English tightening (prompt-only).
   * Ignored unless effective plan is morsy-urgent (server validates).
   */
  experimentalMorsyIntercallEmbeddedEnglishPrompt?: boolean;
  /**
   * Basic · Morsy Urgent only: minimal OpenAI translation experiment (no glossary/repair/retries).
   */
  experimentalMorsyBasicCleanTranslation?: boolean;
  /** Basic · Morsy Urgent only: append-only chunk translation experiment. */
  experimentalMorsyUrgentChunkTranslationV2?: boolean;
  /** trial-hetzner only — server clean Hetzner path (glossaryStrict off; mirrors trial-openai dispatch). */
  trialHetznerCleanTranslation?: boolean;
};

async function translateViaPrimaryApi(
  text: string,
  sourceLang: string,
  targetLang: string,
  options?: TranslateApiOptions,
): Promise<PrimaryTranslationResult> {
  const isFinal = Boolean(options?.isFinal);
  // Live: one retry on transient errors; timeouts scale with length so long turns are not cut off mid-stream.
  const MAX_ATTEMPTS = isFinal ? 2 : 2;
  // Long cumulative live strings — allow full 30s per attempt (product: coverage over cost).
  const REQUEST_TIMEOUT_MS = 30_000;
  const fatal503Codes = new Set([
    "TRANSLATION_NOT_CONFIGURED",
    "TRANSLATION_UNAVAILABLE",
    "TRANSLATION_SERVICE_AUTH",
    "TRANSLATION_RATE_LIMITED",
    "TRANSLATION_BILLING",
    "TRANSLATION_LANGUAGE",
    "LIBRETRANSLATE_FAILED",
    "HETZNER_MT_LANE_UNASSIGNED",
    "SESSION_CAPACITY_LIMIT",
    "OPENAI_AUTH_FAILED",
    "OPENAI_RATE_LIMITED",
    "OPENAI_BILLING",
    "OPENAI_WRONG_LANGUAGE",
  ]);

  const externalSignal = options?.signal;

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    if (externalSignal?.aborted) {
      liveBlankTracePrimaryApiEvent({
        exit: "abort_before_attempt",
        attempt,
        aborted: true,
      });
      return { outcome: "ok", text: "" };
    }

    const controller = new AbortController();
    const timeoutId  = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    if (externalSignal) {
      externalSignal.addEventListener("abort", () => controller.abort(), { once: true });
    }
    try {
      const cleanExperiment = options?.experimentalMorsyBasicCleanTranslation === true;
      const chunkV2Experiment = options?.experimentalMorsyUrgentChunkTranslationV2 === true;
      const terminologyMode = readTerminologyMode() === "hybrid" ? "hybrid" : "full";
      const bodyObj = {
        text,
        srcLang:              sourceLang,
        tgtLang:              targetLang,
        streamingDelta:       Boolean(options?.streamingDelta),
        isFinal:              Boolean(options?.isFinal),
        glossaryStrictMode:
          cleanExperiment ||
          chunkV2Experiment ||
          options?.trialHetznerCleanTranslation
            ? false
            : readGlossaryStrictEnabled(),
        terminologyMode:      cleanExperiment || chunkV2Experiment ? "full" : terminologyMode,
        ...(options?.sessionId != null && options.sessionId > 0 ? { sessionId: options.sessionId } : {}),
        ...(options?.segmentId ? { segmentId: options.segmentId } : {}),
        ...(options?.clientSeq != null ? { clientSeq: options.clientSeq } : {}),
        ...(chunkV2Experiment
          ? { experimentalMorsyUrgentChunkTranslationV2: true as const }
          : {}),
        ...(cleanExperiment && !chunkV2Experiment
          ? { experimentalMorsyBasicCleanTranslation: true as const }
          : {}),
        ...(!cleanExperiment && options?.experimentalBasicMorsyOpenAiOnly === true
          ? { experimentalBasicMorsyOpenAiOnly: true as const }
          : {}),
        ...(!cleanExperiment && options?.experimentalMorsyIntercallEmbeddedEnglishPrompt === true
          ? { experimentalMorsyIntercallEmbeddedEnglishPrompt: true as const }
          : {}),
      };
      const bodyJson = JSON.stringify(bodyObj);
      const dirTraceId = options?.directionTraceId;
      if (dirTraceId) {
        liveDirectionTraceApiRequest({
          correlationId:     dirTraceId,
          srcLang:           sourceLang,
          tgtLang:           targetLang,
          streamingDelta:    Boolean(options?.streamingDelta),
          isFinal:           Boolean(options?.isFinal),
          apiPayloadCharLen: bodyJson.length,
          srcTgtMismatch:    matchesLang(sourceLang, targetLang),
          bodySnippet:       liveDirectionTraceSnippet(text),
        });
      }
      const r = await fetch("/api/transcription/translate", {
        method:      "POST",
        headers:     { "Content-Type": "application/json" },
        credentials: "include",
        signal:      controller.signal,
        body:        bodyJson,
      });
      clearTimeout(timeoutId);
      if (r.ok) {
        const d = await r.json() as {
          translated?: string;
          appliedGlossaryTerms?: string[];
          translationEngine?: TranslationEngineHint;
        };
        const rf = d.translated;
        let exit: PrimaryApiTraceExit = "http_ok_non_empty";
        let rawTranslatedLen: number | undefined;
        let trimmedLen = 0;
        if (rf === undefined) {
          exit = "http_ok_translated_missing";
        } else if (rf === null) {
          exit = "http_ok_translated_nullish_empty";
          rawTranslatedLen = 0;
        } else {
          const rs = String(rf);
          rawTranslatedLen = rs.length;
          trimmedLen = rs.trim().length;
          if (trimmedLen === 0) {
            exit = rs.length === 0 ? "http_ok_translated_nullish_empty" : "http_ok_translated_whitespace_only";
          }
        }
        liveBlankTracePrimaryApiEvent({
          exit,
          attempt,
          httpStatus: r.status,
          rawTranslatedLen,
          trimmedLen,
        });
        return {
          outcome: "ok",
          text: d.translated?.trim() ?? "",
          appliedGlossaryTerms: Array.isArray(d.appliedGlossaryTerms) ? d.appliedGlossaryTerms : undefined,
          translationEngine: d.translationEngine,
        };
      }

      if (r.status === 503) {
        const raw = await r.text();
        let j: { code?: string; error?: string } | null = null;
        try {
          j = JSON.parse(raw) as { code?: string; error?: string };
        } catch {
          /* ignore */
        }
        if (j?.code && fatal503Codes.has(j.code)) {
          liveBlankTracePrimaryApiEvent({
            exit: "http_503_fatal_try_fallback",
            attempt,
            httpStatus: 503,
          });
          return {
            outcome:     "try_fallback",
            userMessage: j.error ??
              (j.code === "TRANSLATION_NOT_CONFIGURED"
                ? "Translation is unavailable: configure OpenAI on the API server."
                : "Translation is temporarily unavailable."),
          };
        }
        // Never treat 503 as success with empty text.
        if (attempt === MAX_ATTEMPTS) {
          liveBlankTracePrimaryApiEvent({
            exit: "http_503_try_fallback_last_attempt",
            attempt,
            httpStatus: 503,
          });
          return {
            outcome:     "try_fallback",
            userMessage:
              j?.error ??
              "Translation is temporarily unavailable. Basic/Professional use LibreTranslate — check network or LIBRETRANSLATE_URL on the API server.",
          };
        }
        await new Promise<void>(res => setTimeout(res, 700 * attempt));
        continue;
      }

      if (r.status === 403) {
        const raw403 = await r.text();
        try {
          const j403 = JSON.parse(raw403) as { code?: string; error?: string };
          if (j403.code === "DAILY_LIMIT_REACHED") {
            const m = typeof j403.error === "string" && j403.error.trim() ? j403.error.trim() : DAILY_LIMIT_STOP_MESSAGE;
            liveBlankTracePrimaryApiEvent({
              exit: "http_403_daily_limit",
              attempt,
              httpStatus: 403,
            });
            return { outcome: "daily_limit", message: m };
          }
          if (j403.code === "TRANSLATION_PLAN_REQUIRED") {
            liveBlankTracePrimaryApiEvent({
              exit: "http_403_translation_plan_ok_empty",
              attempt,
              httpStatus: 403,
            });
            return { outcome: "ok", text: "" };
          }
        } catch {
          /* fall through */
        }
        liveBlankTracePrimaryApiEvent({
          exit: "http_403_try_fallback",
          attempt,
          httpStatus: 403,
        });
        return {
          outcome:     "try_fallback",
          userMessage: "Session expired or access denied — refresh the page and sign in again.",
        };
      }

      if (r.status === 401) {
        liveBlankTracePrimaryApiEvent({
          exit: "http_401_try_fallback",
          attempt,
          httpStatus: 401,
        });
        return {
          outcome:     "try_fallback",
          userMessage: "Session expired or access denied — refresh the page and sign in again.",
        };
      }

      if (r.status >= 400 && r.status < 500 && r.status !== 429 && r.status !== 503) {
        liveBlankTracePrimaryApiEvent({
          exit: "http_4xx_silent_empty",
          attempt,
          httpStatus: r.status,
        });
        return { outcome: "ok", text: "" };
      }

      if (attempt === MAX_ATTEMPTS) {
        liveBlankTracePrimaryApiEvent({
          exit: "http_5xx_try_fallback_last_attempt",
          attempt,
          httpStatus: r.status,
        });
        return {
          outcome:     "try_fallback",
          userMessage:
            "Translation service returned an error — try again. If it persists, check API logs and OpenAI key/billing.",
        };
      }
    } catch (e) {
      clearTimeout(timeoutId);
      const fetchErrorName =
        e && typeof e === "object" && "name" in e ? String((e as { name?: string }).name ?? "unknown") : "unknown";
      if (externalSignal?.aborted) {
        liveBlankTracePrimaryApiEvent({
          exit: "catch_abort_ok_empty",
          attempt,
          aborted: true,
          fetchErrorName,
        });
        return { outcome: "ok", text: "" };
      }
      if (attempt === MAX_ATTEMPTS) {
        liveBlankTracePrimaryApiEvent({
          exit: "catch_try_fallback_network",
          attempt,
          fetchErrorName,
        });
        return {
          outcome:     "try_fallback",
          userMessage:
            "Cannot reach the translation service (timeout or network error). If transcription still works, the API may be paused or OpenAI may be misconfigured on the server.",
        };
      }
    }
    if (attempt < MAX_ATTEMPTS) {
      if (externalSignal?.aborted) {
        liveBlankTracePrimaryApiEvent({
          exit: "abort_before_retry_sleep",
          attempt,
          aborted: true,
        });
        return { outcome: "ok", text: "" };
      }
      await new Promise<void>(res => setTimeout(res, 700 * attempt));
    }
  }
  liveBlankTracePrimaryApiEvent({
    exit: "exhausted_try_fallback",
    attempt: MAX_ATTEMPTS,
  });
  return {
    outcome:     "try_fallback",
    userMessage: "Translation service unavailable.",
  };
}

type FetchTranslationOptions = TranslateApiOptions & {
  /** Full segment source when `text` is a delta — used if public fallback runs (needs whole sentence). */
  fullSegmentForFallback?: string;
  /** Fired when the server applied strict glossary replacements (non-empty list). */
  onGlossaryApplied?: (terms: string[]) => void;
};

type FetchTranslationResult = {
  text: string;
  /** Public fallback translated the full segment while we were in delta mode — replace the cell, do not append. */
  replaceStreamColumn: boolean;
  dailyLimitReached?: boolean;
  dailyLimitMessage?: string;
  /** From API: Libre MT output must not go through aggressive client polish (drops clauses). */
  translationEngine?: TranslationEngineHint;
};

function traceDispatchGuard(
  traceId: string,
  phase: "before_fetch_loop" | "after_fetch_before_paint",
  code: string,
  snapshot: {
    mySeq: number;
    lastAppliedSeq: number;
    lastShownSeq: number;
    requestIsFinal: boolean;
    isFinalDispatch: boolean;
    aborted?: boolean;
    translationLocked?: boolean;
    hardFinalRequested?: boolean;
    finalizing?: boolean;
    isClosed?: boolean;
  },
): void {
  if (!liveBlankTraceEnabled() || !traceId) return;
  liveBlankTraceGuard({
    traceId,
    phase,
    code,
    ...snapshot,
  });
}

async function fetchTranslation(
  text: string,
  sourceLang: string,
  targetLang: string,
  onTranslationIssue?: (message: string) => void,
  options?: FetchTranslationOptions,
): Promise<FetchTranslationResult> {
  const dirTraceId = options?.directionTraceId;
  const primary = await translateViaPrimaryApi(text, sourceLang, targetLang, options);
  if (liveDirectionTraceEnabled() && dirTraceId) {
    const compareSource = options?.fullSegmentForFallback ?? text;
    const fullLen = options?.fullSegmentForFallback?.length ?? text.length;
    const pt = primary.outcome === "ok" ? primary.text : "";
    const trimmed = pt.trim();
    const looksEcho = primary.outcome === "ok" && looksLikeUntranslatedCopy(compareSource, pt);
    const srcTgtEqualBug = matchesLang(sourceLang, targetLang);
    const sameLanguageSuspect = looksEcho || (trimmed.length > 0 && srcTgtEqualBug);
    const srcSnip = liveDirectionTraceSnippet(compareSource);
    const trSnip = liveDirectionTraceSnippet(pt);
    liveDirectionTraceFetchResult({
      correlationId:             dirTraceId,
      requestIsFinal:            Boolean(options?.isFinal),
      useStreamingDelta:         Boolean(options?.streamingDelta),
      apiTextLen:                text.length,
      fullTextLen:               fullLen,
      translatedTrimLen:         trimmed.length,
      looksLikeUntranslatedEcho: looksEcho,
      srcTgtEqualBug,
      sameLanguageSuspect,
      ...(srcSnip !== undefined ? { sourceSnippet: srcSnip } : {}),
      ...(trSnip !== undefined ? { translatedSnippet: trSnip } : {}),
    });
  }
  if (liveBlankTraceEnabled()) {
    let outcome: "ok_text" | "ok_empty" | "daily_limit" | "try_fallback_empty";
    if (primary.outcome === "ok") {
      outcome = primary.text.trim().length > 0 ? "ok_text" : "ok_empty";
    } else if (primary.outcome === "daily_limit") {
      outcome = "daily_limit";
    } else {
      outcome = "try_fallback_empty";
    }
    liveBlankTraceFetchPack({
      outcome,
      trimmedResponseLen: primary.outcome === "ok" ? primary.text.trim().length : 0,
      dailyLimit: primary.outcome === "daily_limit",
    });
  }
  if (primary.outcome === "ok") {
    const applied = primary.appliedGlossaryTerms ?? [];
    if (applied.length) options?.onGlossaryApplied?.(applied);
    return {
      text: primary.text,
      replaceStreamColumn: false,
      translationEngine: primary.translationEngine,
    };
  }
  if (primary.outcome === "daily_limit") {
    return {
      text:                "",
      replaceStreamColumn: false,
      dailyLimitReached:   true,
      dailyLimitMessage:   primary.message,
    };
  }

  // Public fallback can introduce mixed-language or delayed rewrites.
  // Keep interpreter output stable: if primary fails, skip this update.
  if (primary.userMessage) onTranslationIssue?.(primary.userMessage);
  return { text: "", replaceStreamColumn: false };
}

// ── Admin click-to-copy ────────────────────────────────────────────────────────
// For admin users only: clicking any transcription/translation text paragraph
// copies its content to the clipboard and flashes a brief green highlight.
function wireClickToCopy(el: HTMLElement): void {
  el.style.cursor = "pointer";
  el.title        = "Click to copy";
  el.addEventListener("click", () => {
    const text = el.textContent?.trim() ?? "";
    if (!text || text === "…") return;
    void navigator.clipboard.writeText(text).then(() => {
      const prev = el.style.backgroundColor;
      el.style.transition      = "background-color 0.15s";
      el.style.backgroundColor = "rgba(34,197,94,0.15)";
      setTimeout(() => { el.style.backgroundColor = prev; }, 700);
    });
  });
}

// Apply inline font-size/line-height that inherit the CSS variables set by workspace.
function applyTextStyle(el: HTMLElement) {
  el.style.fontSize   = "var(--ts-font-size, 14px)";
  el.style.lineHeight = "var(--ts-line-height, 1.625)";
}

function collapseWs(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

/** UTF-16 code-unit LCP slice length (Arabic-aware enough for deterministic client merge — no normalization). */
function longestCommonUtf16PrefixLen(a: string, b: string): number {
  const n = Math.min(a.length, b.length);
  let i = 0;
  for (; i < n; i++) {
    if (a.charCodeAt(i) !== b.charCodeAt(i)) break;
  }
  return i;
}

/**
 * **Morsy isolated dual-span**: remove the Arabic already represented in **`transStableEl`** when the newest
 * full translation shares the same opening word-prefix as **`stablePlain`** — avoids duplicated clauses in **`transLive`**.
 */
function translationArabicStableWordStripRemainder(stablePlain: string, fullArabic: string): string {
  const stabW = collapseWs(stablePlain).split(/\s+/).filter(Boolean);
  const fullTrim = fullArabic.trim();
  if (stabW.length === 0) return fullTrim;

  const fullW = collapseWs(fullArabic).split(/\s+/).filter(Boolean);
  if (fullW.length === 0) return "";
  if (fullW.length < stabW.length) return fullTrim;

  for (let i = 0; i < stabW.length; i++) {
    if (collapseWs(fullW[i] ?? "") !== collapseWs(stabW[i] ?? "")) return fullTrim;
  }
  return fullW.slice(stabW.length).join(" ").trim();
}

/**
 * **Morsy isolated**: concatenate **previously painted live remainder** + **new remainder** sharing a longest
 * UTF-16 common prefix → append-oriented refinement instead of overwriting the entire live Arabic string each poll.
 *
 * Does **not** change MT output upstream — reconciliation only (`morsy-intercall-isolated-experiment` dual-span paint).
 */
function translationMergeArabicLiveRemainderPreservePrefix(
  prevRemainderDisplayed: string,
  nextRemainderFromApi: string,
  englishExtendMonotone: boolean,
): string {
  const p = prevRemainderDisplayed.trim();
  const n = nextRemainderFromApi.trim();
  if (!englishExtendMonotone || !p) return n;

  // Large regression in length despite English growth usually means stale prefer-prev + partial glitch — adopt API tail.
  if (n.length + 72 < p.length) return n;

  const lcp = longestCommonUtf16PrefixLen(p, n);
  const maxLen = Math.max(p.length, n.length);

  // Full rephrase (no credible shared prefix across longer strings): accept fresh remainder.
  if (lcp < Math.max(8, Math.floor(maxLen * 0.04)) && maxLen > 36) return n;

  return `${p.slice(0, lcp)}${n.slice(lcp)}`;
}

/** Cumulative LIVE-buffer evidence gates for {@link tryLockSegmentDirectionFromTokens} (same spirit as majoritySourceFromFirstWords). */
const DIRECTION_LOCK_MIN_WORDS = 3;
const DIRECTION_LOCK_MIN_CHARS = 10;

/** True when the translation cell already shows text we should treat as a real translation (not blank / placeholder-only). */
function translationCellLooksFilled(el: HTMLParagraphElement): boolean {
  const t = (el.textContent ?? "").trim();
  if (!t) return false;
  if (t === "…") return false;
  return true;
}

function countWords(text: string): number {
  return text.trim().split(/\s+/).filter(Boolean).length;
}

function endsWithPhraseBoundary(s: string): boolean {
  const t = s.trim();
  if (!t) return false;
  return /[.!?؟،。！？:;]\s*$/u.test(t);
}

/** Whitespace normalize only — do NOT drop consecutive identical tokens (faithful interpreting when the speaker repeats words). */
function dedupeConsecutiveTranslationTokens(raw: string): string {
  return collapseWs(raw);
}

function tokenOverlapRatio(a: string, b: string): number {
  const ta = a.toLowerCase().split(/\s+/).filter(Boolean);
  const tb = b.toLowerCase().split(/\s+/).filter(Boolean);
  if (ta.length < 2 || tb.length < 2) return 0;
  const setA = new Set(ta);
  let hit = 0;
  for (const w of tb) if (setA.has(w)) hit++;
  return hit / Math.max(ta.length, tb.length);
}

function looksLikeUntranslatedCopy(source: string, candidate: string): boolean {
  const s = collapseWs(source);
  const c = collapseWs(candidate);
  if (!s || !c) return false;
  if (s.length < 12 || c.length < 12) return false;
  if (s === c) return true;
  if (s.includes(c) || c.includes(s)) return true;
  const r = Math.max(tokenOverlapRatio(s, c), tokenOverlapRatio(c, s));
  return r >= 0.88;
}

function buildDirectionHypothesisTags(p: {
  hardGuardTriggered: boolean;
  snappedPersistApplied: boolean;
  persistGatePassed: boolean;
  majorityHint: string | null;
  segmentSourceLangBeforePersist: string | null;
  langParam: string;
  dispatchLang: string;
  fetchAborted: boolean;
}): ("flip" | "late_lock" | "early_lock" | "stale_lock" | "noisy_mixed" | "race")[] {
  const t: ("flip" | "late_lock" | "early_lock" | "stale_lock" | "noisy_mixed" | "race")[] = [];
  if (p.hardGuardTriggered) t.push("flip");
  if (!p.snappedPersistApplied && !p.persistGatePassed && p.majorityHint === null) t.push("late_lock");
  if (p.snappedPersistApplied) t.push("early_lock");
  if (
    p.segmentSourceLangBeforePersist &&
    !matchesLang(p.segmentSourceLangBeforePersist, p.langParam)
  ) {
    t.push("stale_lock");
  }
  if (p.majorityHint && !matchesLang(p.majorityHint, p.dispatchLang)) t.push("noisy_mixed");
  if (p.fetchAborted) t.push("race");
  return t;
}

/** Emit once per LIVE dispatch when API text still looks like source (direction or MT echo). */
function emitLiveDirectionSameLanguageFailure(args: {
  correlationId: string;
  segmentId: string;
  isFinalDispatch: boolean;
  sourceFullText: string;
  translatedAfterRetries: string;
  srcLangSent: string;
  tgtLangSent: string;
  detectedLangRef: string;
  segmentSourceLang: string | null;
  dispatchLang: string;
  chosenSource: string;
  majorityHint: string | null;
  useStreamingDelta: boolean;
  requestIsFinal: boolean;
  paintOutcome: "painted" | "suppressed_blank" | "suppressed_dedupe_empty" | "suppressed_prefer_prev" | "guard_drop" | "unknown";
  hypothesisTags: ("flip" | "late_lock" | "early_lock" | "stale_lock" | "noisy_mixed" | "race")[];
}): void {
  if (!liveDirectionTraceEnabled() || !args.correlationId) return;
  if (args.isFinalDispatch) return;
  const tr = args.translatedAfterRetries.trim();
  if (!tr || !looksLikeUntranslatedCopy(args.sourceFullText, tr)) return;
  liveDirectionTraceSameLanguageFailure({
    correlationId: args.correlationId,
    segmentId: args.segmentId,
    sourceText: args.sourceFullText,
    translatedText: tr,
    srcLangSent: args.srcLangSent,
    tgtLangSent: args.tgtLangSent,
    detectedLangRef: args.detectedLangRef,
    segmentSourceLang: args.segmentSourceLang,
    dispatchLang: args.dispatchLang,
    chosenSource: args.chosenSource,
    majorityHint: args.majorityHint,
    useStreamingDelta: args.useStreamingDelta,
    requestIsFinal: args.requestIsFinal,
    paintOutcome: args.paintOutcome,
    hypothesisTags: args.hypothesisTags,
  });
}

/** Split on closing sentence punctuation (Latin, Arabic, CJK full-width) for paraphrase dedupe. */
const INTERPRETER_SENTENCE_SPLIT_RE = /(?<=[.!?؟。！？])\s+/u;

/**
 * Final translation only (via {@link maybePolishTranslationForTarget}): drop adjacent sentences that
 * paraphrase the same clause (common after rapid NF revisions). Not applied on live streaming merges.
 */
function dedupeAdjacentParaphraseSentences(raw: string): string {
  let t = collapseWs(raw);
  for (let pass = 0; pass < 4; pass++) {
    const sents = t.split(INTERPRETER_SENTENCE_SPLIT_RE).map(s => s.trim()).filter(Boolean);
    if (sents.length < 2) return t;
    const out: string[] = [sents[0]!];
    for (let i = 1; i < sents.length; i++) {
      const cur = sents[i]!;
      const prev = out[out.length - 1]!;
      if (prev.length < 18 || cur.length < 18) {
        out.push(cur);
        continue;
      }
      const r = Math.max(tokenOverlapRatio(prev, cur), tokenOverlapRatio(cur, prev));
      if (r >= 0.52) {
        // Identical / verbatim repeated sentence — keep both (speaker emphasis, stuttering, or deliberate repeat).
        if (collapseWs(prev) === collapseWs(cur)) {
          out.push(cur);
          continue;
        }
        if (cur.length >= prev.length) {
          out[out.length - 1] = cur;
        }
        continue;
      }
      out.push(cur);
    }
    const joined = collapseWs(out.join(" "));
    if (joined === t) break;
    t = joined;
  }
  return t;
}

/**
 * Dedupe consecutive identical tokens, trim junk leading punctuation, collapse
 * doubled marks, fix split "? … لليوم؟" from incremental errors.
 */
function polishArabicInterpreterTranslation(raw: string): string {
  let t = collapseWs(raw);
  t = t.replace(/^[.؟!،。'"“”\s\u200c\u200f\u200e]+/u, "").trim();
  t = t.replace(/([.؟!?])\1+/g, "$1");
  t = t.replace(/([^؟?\n]+)[؟?]\s*لليوم[؟?]\s*$/u, "$1 اليوم؟");
  // Live + final often append two paraphrases of the same closing (e.g. "…وأشعر…" + "كانت هذه واحدة أخرى…").
  const sents = t.split(INTERPRETER_SENTENCE_SPLIT_RE).map(s => s.trim()).filter(Boolean);
  if (sents.length >= 2) {
    const last = sents[sents.length - 1]!;
    const prev = sents[sents.length - 2]!;
    // High threshold only: low values dropped whole closing sentences on valid multi-sentence medical turns.
    if (
      last.length >= 12 &&
      prev.length >= 12 &&
      tokenOverlapRatio(prev, last) >= 0.82 &&
      collapseWs(prev) !== collapseWs(last)
    ) {
      return collapseWs(sents.slice(0, -1).join(" "));
    }
  }
  return collapseWs(t);
}

/** Hebrew translation column: same token hygiene + ?-tail dedupe as Latin/Cyrillic. */
function polishHebrewInterpreterTranslation(raw: string): string {
  let t = collapseWs(raw);
  t = t.replace(/^[.?!،。'"“”\s\u0590-\u05FF\u200c\u200f\u200e]+/u, "").trim();
  t = t.replace(/([.?!?])\1+/g, "$1");
  t = trimOverlappingDuplicateQuestionTail(t);
  const sents = t.split(INTERPRETER_SENTENCE_SPLIT_RE).map(s => s.trim()).filter(Boolean);
  if (sents.length >= 2) {
    const last = sents[sents.length - 1]!;
    const prev = sents[sents.length - 2]!;
    if (
      last.length >= 14 &&
      prev.length >= 14 &&
      tokenOverlapRatio(prev, last) >= 0.82 &&
      collapseWs(prev) !== collapseWs(last)
    ) {
      return collapseWs(sents.slice(0, -1).join(" "));
    }
  }
  return collapseWs(t);
}

/**
 * Latin-script targets (en, fr, de, es, pt, it, nl, …): English-only phrase cleanup +
 * duplicate question/sentence tails (same family of fixes as en↔ar live output).
 */
function polishLatinScriptInterpreterTranslation(raw: string, targetBase: string): string {
  let t = collapseWs(raw);
  if (targetBase === "en") {
    t = t.replace(/\?\s*Complete confidentiality, right\?$/i, "?");
    t = t.replace(/,\s*okay\?\s+Complete confidentiality, right\?$/i, ", okay?");
    t = t.replace(/\bokay\?\s+Complete confidentiality, right\?$/i, "okay?");
  }
  t = trimOverlappingDuplicateQuestionTail(t);
  const sents = t.split(INTERPRETER_SENTENCE_SPLIT_RE).map(s => s.trim()).filter(Boolean);
  if (sents.length >= 2) {
    const last = sents[sents.length - 1]!;
    const prev = sents[sents.length - 2]!;
    if (last.length >= 14 && prev.length >= 14) {
      const r = tokenOverlapRatio(prev, last);
      if (r >= 0.82 && collapseWs(prev) !== collapseWs(last)) {
        return collapseWs(sents.slice(0, -1).join(" "));
      }
    }
  }
  return collapseWs(t);
}

/** Cyrillic, Greek, and similar: ?/. ! tail echoes without English-specific regexes. */
function polishQuestionMarkFamilyTargetTranslation(raw: string): string {
  let t = collapseWs(raw);
  t = trimOverlappingDuplicateQuestionTail(t);
  const sents = t.split(INTERPRETER_SENTENCE_SPLIT_RE).map(s => s.trim()).filter(Boolean);
  if (sents.length >= 2) {
    const last = sents[sents.length - 1]!;
    const prev = sents[sents.length - 2]!;
    if (
      last.length >= 14 &&
      prev.length >= 14 &&
      tokenOverlapRatio(prev, last) >= 0.82 &&
      collapseWs(prev) !== collapseWs(last)
    ) {
      return collapseWs(sents.slice(0, -1).join(" "));
    }
  }
  return collapseWs(t);
}

function polishCjkTargetTranslation(raw: string): string {
  let t = collapseWs(raw);
  t = t.replace(/([。！？?!])\1+/gu, "$1");
  return collapseWs(t);
}

/** Remaining scripts (th, hi, …): token dedupe + generic doubled sentence punctuation. */
function polishGenericTargetTranslation(raw: string): string {
  let t = collapseWs(raw);
  t = t.replace(/([.!?。！？؟])\1+/gu, "$1");
  return collapseWs(t);
}

/** Drop a trailing clause that repeats the previous question segment (live PT/ES often echoes the closing). */
function trimOverlappingDuplicateQuestionTail(raw: string): string {
  let t = collapseWs(raw);
  for (let pass = 0; pass < 2; pass++) {
    const positions: number[] = [];
    for (let i = 0; i < t.length; i++) if (t[i] === "?") positions.push(i);
    if (positions.length < 2) break;
    const i2 = positions[positions.length - 1];
    const i1 = positions[positions.length - 2];
    const between = t.slice(i1 + 1, i2).trim();
    const after = t.slice(i2 + 1).trim().replace(/\?+$/u, "").trim();
    if (between.length >= 4 && after.length >= 8) {
      const r = tokenOverlapRatio(between, after);
      const bl = between.toLowerCase();
      const al = after.toLowerCase();
      if (r >= 0.38 || al.includes(bl) || bl.includes(al)) {
        t = collapseWs(t.slice(0, i2 + 1));
        continue;
      }
    }
    if (after.length <= 1 && between.length >= 3 && positions.length >= 3) {
      const i0 = positions[positions.length - 3];
      const earlier = t.slice(i0 + 1, i1).trim();
      if (tokenOverlapRatio(earlier, between) >= 0.45) {
        t = collapseWs(t.slice(0, i1 + 1));
        continue;
      }
    }
    break;
  }
  return t;
}

/**
 * THE FINAL BOSS (canonical) · final-column polish: whitespace + adjacent paraphrase merge (verbatim repeats kept), then script-family
 * fixes (same baseline for every target language).
 */
function maybePolishTranslationForTarget(text: string, targetLang: string): string {
  const base = targetLang.split("-")[0]?.toLowerCase() ?? "";
  if (!base) return text;
  const prepped = dedupeAdjacentParaphraseSentences(dedupeConsecutiveTranslationTokens(text));
  if (ARABIC_SCRIPT_TARGET_LANGS.has(base)) return polishArabicInterpreterTranslation(prepped);
  if (HEBREW_SCRIPT_TARGET_LANGS.has(base)) return polishHebrewInterpreterTranslation(prepped);
  if (LATIN_SCRIPT_TARGET_LANGS.has(base)) return polishLatinScriptInterpreterTranslation(prepped, base);
  if (CYRILLIC_SCRIPT_TARGET_LANGS.has(base) || GREEK_SCRIPT_TARGET_LANGS.has(base)) {
    return polishQuestionMarkFamilyTargetTranslation(prepped);
  }
  if (CJK_TARGET_LANG_BASES.has(base)) return polishCjkTargetTranslation(prepped);
  if (HANGUL_TARGET_LANG_BASES.has(base)) return polishQuestionMarkFamilyTargetTranslation(prepped);
  return polishGenericTargetTranslation(prepped);
}

function hasVisibleText(text: string | null | undefined): boolean {
  return Boolean(text && text.trim().length > 0);
}

/**
 * Rendering/orchestration only (Morsy isolated sandbox): Soniox non-final payloads may overlap text already
 * committed as finals — write only the **novel hypothesis tail** into `{@link activeBubbleNFRef}` so finalized
 * copy is not mirrored or rewritten in the NF region.
 */
function nfVisibleTailBeyondCommitted(committedLogical: string, nfRaw: string): string {
  const n = nfRaw;
  if (!hasVisibleText(n)) return "";
  const cTrim = committedLogical.trimEnd();
  if (!hasVisibleText(cTrim)) return n;
  if (n.startsWith(cTrim)) return n.slice(cTrim.length);
  const cLow = cTrim.toLowerCase();
  const nLow = n.toLowerCase();
  if (nLow.startsWith(cLow)) return n.slice(cTrim.length);

  const maxLen = Math.min(cTrim.length, n.length);
  for (let k = maxLen; k >= 1; k--) {
    if (cTrim.slice(-k) === n.slice(0, k)) return n.slice(k);
  }
  const maxL2 = Math.min(cLow.length, nLow.length);
  for (let k = maxL2; k >= 1; k--) {
    if (cLow.slice(-k) === nLow.slice(0, k)) return n.slice(k);
  }
  return n;
}

/** Sets direction / lang on container and typography + HTML on body (same element for prod; dual-span layouts use `bodyEl` only while `rootDirEl` is the `<p>`). */
function applyTranslationTypographyCore(rootDirEl: HTMLElement, bodyEl: HTMLElement, newTranslation: string): void {
  const { rtl, arabicScript } = getTranslationTypographyMeta(newTranslation);
  rootDirEl.dir             = rtl ? "rtl" : "ltr";
  rootDirEl.style.textAlign = rtl ? "right" : "";
  const html = wrapAsciiDigitRunsWithLtrSpans(newTranslation);
  if (rtl) {
    if (arabicScript) {
      rootDirEl.lang = "ar";
      bodyEl.className = CLS.transText + " ts-arabic";
    } else {
      rootDirEl.lang = "he";
      bodyEl.className = CLS.transText;
    }
    bodyEl.innerHTML = html;
  } else {
    rootDirEl.removeAttribute("lang");
    bodyEl.className = CLS.transText;
    bodyEl.innerHTML = html;
  }
}

/** Live + final: replace the translation cell (innerHTML on a single element — see {@link applyTranslationForBubbleState}). */
function applyTranslationTypography(el: HTMLParagraphElement, newTranslation: string): void {
  applyTranslationTypographyCore(el, el, newTranslation);
}

// ── Per-bubble translation state ───────────────────────────────────────────────
// Each segment gets its own isolated state object. dispatchTranslation closures
// capture the state object at the time of dispatch, so in-flight requests from
// a previous segment can NEVER write into a later segment's DOM element.
interface BubbleTransState {
  segmentId:          string;
  /** True after segment boundary close — blocks late live flush/translate for this segment (final responses still allowed). */
  isClosed:           boolean;
  /** Highest translation dispatch seq successfully applied to DOM (OpenAI-path stale-response guard). */
  lastAppliedSeq:     number;
  transTextEl:       HTMLParagraphElement;
  /**
   * Dual-span layouts: finalized text target + volatile live tail.
   * - **Legacy Intercall**: live clears stable each tick (see `{@link applyTranslationForBubbleState}`).
   * - **Morsy Urgent stable+tail** ({@link applyTranslationForMorsyStableTail}): finalized text stays in stable during live churn.
   * When both null, translations use {@link BubbleTransState.transTextEl} alone (production defaults).
   */
  transStableEl:     HTMLSpanElement | null;
  transLiveEl:       HTMLSpanElement | null;
  seq:               number;   // incremented on every dispatch FOR THIS bubble
  lastShownSeq:      number;   // highest seq whose result was written to DOM
  lastShownLen:      number;   // char length of last shown translation (for stabilization)
  finalizing:        boolean;  // true once softFinalize has been called — blocks in-flight polls
  translationLocked: boolean;  // true after first finalized translation — no further updates
  /** Source prefix already reflected in the translation column (streaming); final pass replaces all. */
  streamCommittedSource: string;
  /** Abort current live translate when superseded (debounced dispatch / final / close). */
  liveTranslationAbort: AbortController | null;
  /** Last normalized live source seen (final + NF). */
  lastLiveSource:        string;
  /** Timestamp when lastLiveSource changed. */
  lastLiveSourceTs:      number;
  /** One-time early non-final translation hint for this segment. */
  earlyHintSent:         boolean;
  /** Word count at the last non-final preview dispatch (LIVE_PREVIEW_WORD_STEP gating). */
  lastPreviewWordsSent:  number;
  /** Count of finalized tokens committed in this segment. */
  finalTokensSeen:       number;
  /** Last observed raw NF text used for append-only NF rendering. */
  lastNfRawText:         string;
  /** Latest normalized, confirmed (final-only) source text for this segment. */
  lastConfirmedSource:   string;
  /** Last confirmed source already dispatched for live translation. */
  lastConfirmedSourceTranslated: string;
  /** Last live source sent to translator (prevents tight same-text loops). */
  lastRequestedLiveSource: string;
  /** When last live source request was sent. */
  lastRequestedLiveAtMs: number;
  /** Throttle WS hint retries when source matches bookkeeping but translation cell is still empty. */
  lastEmptyCellHintDispatchAtMs: number;
  /** Throttle hint retries when translation may be truncated vs source (same source string). */
  lastTruncationRetryHintAtMs: number;
  /** Latest computed live translation candidate not yet committed to visible UI. */
  pendingDisplayTranslation: string;
  /** Once true, ignore any late interim responses for this segment. */
  hardFinalRequested: boolean;
  /** Locked source language for this segment (set once from first visible token with a language tag). */
  segmentSourceLang:     string | null;
  /** Locked target language (opposite side of selected pair). */
  segmentTargetLang:     string | null;
  /**
   * Morsy isolated sandbox: append-only transcript of **final-only** originals mirrored for this segment —
   * never shortened while the segment stays open ({@link flushFinalTextRenderQueue} increments it with queued finals).
   * Used instead of `{@link activeBubbleRef}.textContent` reads so hypotheses cannot desync bookkeeping from DOM append-only invariant.
   */
  lockedCommittedFinalOriginal: string;
  /**
   * **Basic · Morsy Urgent sandbox only**: last collapsed English at live translation paint —
   * used to detect monotone buffer growth (`startsWith`) vs NF revision for Arabic live-band merge
   * (`{@link morsyIsolatedArabicLivePaintRemainder}`).
   */
  morsyArabicAccumLastEnglishCollapsed: string;
  /** Collapsed first completed Arabic clause currently observed for incremental semantic freeze ({@link morsyDrainSemanticArabicClauseFreezes}). */
  morsySemanticFreezePendingClauseCollapsed: string;
  /** Epoch ms when {@link BubbleTransState.morsySemanticFreezePendingClauseCollapsed} was first observed. */
  morsySemanticFreezePendingSinceMs: number;
  /**
   * `finalTokensSeen` snapshot when the pending Arabic clause observation began — incremental freeze waits for
   * strict Soniox final-token growth afterward (`{@link BubbleTransState.finalTokensSeen}`).
   */
  morsySemanticFreezePendingBaselineFinalTok: number;
  /** Isolated original-column: last NF paint written (delta-append vs full-replace orchestration). */
  lastRenderedNfPaint: string;
  /** Isolated NF tail: stabilized speaker key for hypothesis tail — change forces full NF span rewrite. */
  lastNfTailSpeakerKey?: string;
  /** Isolated English semantic freeze scratch — mirrors {@link englishSemanticClauseFreezeDrain}. */
  morsyEnglishFreezePendingClauseCollapsed: string;
  morsyEnglishFreezePendingSinceMs: number;
  morsyEnglishFreezePendingBaselineFinalTok: number;
  morsyEnglishFreezeLastVCollapsed: string;
  /** Collapsed visible original (committed+NF tail) — monotone English growth detector for freeze. */
  morsyEnglishMonotoneTailCollapsed: string;
  /** UTF-16 offset into {@link BubbleTransState.lockedCommittedFinalOriginal}: immutably visible prefix (never rewinds). */
  visibleCommittedBoundary: number;
  /** Canon idle clock for advancing {@link BubbleTransState.visibleCommittedBoundary}. */
  morsyCanonPromotionLockedLen: number;
  morsyCanonPromotionQuietSinceMs: number;
  /** First `nowMs` when visible boundary trailed canon backlog; drives lag ceiling promotion. */
  morsyCanonPromotionBacklogAnchorMs: number | null;
  /**
   * @deprecated Presentation-only rollback: committed column is raw single-span DOM (see flush path); kept null always.
   */
  morsySemanticCommittedHostEl: HTMLSpanElement | null;
  morsySemanticImmutableSpanEl: HTMLSpanElement | null;
  morsySemanticTentativeSpanEl: HTMLSpanElement | null;
  /** Visible NF debounce timer id (presentation only — raw staging is {@link BubbleTransState.morsyVisibleNfStagingPaint}). */
  morsyVisibleNfThrottleTimer: number | null;
  morsyVisibleNfStagingPaint: string;
  morsyVisibleNfCommittedPaint: string;
  /**
   * Basic · Morsy Urgent isolated: **visible** NF tail stabilizer (presentation only; {@link lastNfRawText} stays verbatim Soniox).
   */
  morsyUrgentNfPresentation: MorsyUrgentNfPresentationScratch;
}

type BubbleTransCanonPromotionPaintState = Pick<
  BubbleTransState,
  | "lockedCommittedFinalOriginal"
  | "visibleCommittedBoundary"
  | "morsyCanonPromotionLockedLen"
  | "morsyCanonPromotionQuietSinceMs"
  | "morsyCanonPromotionBacklogAnchorMs"
>;

/**
 * Sole committed originals DOM writer on **`{@link morsyUrgentAppendOnlyTranscriptDomPath}`**:
 * - **Basic · `morsy-urgent`, `trial-hetzner`, `basic-hetzner`, `basic-libre`:** immediate monotone append (no `idle_quiet` / `lag_ceiling` gating).
 * - **Other isolated experiment plans:** promotion scratch + **`{@link projectCommittedOriginalsVisibleUtf16}`**.
 */
function paintMorsyUrgentCanonAppendCommittedOriginalsVisibleDom(
  committedSpan: HTMLSpanElement,
  st: BubbleTransCanonPromotionPaintState,
  nowMs: number,
  basicMorsyUrgentImmediateCommittedAppend: boolean,
): {
  promoted: boolean;
  promoteReason: MorsyCanonPromotionKind;
  boundaryBeforeUtf16: number;
  boundaryAfterUtf16: number;
  idleNeedMsSuggested: number;
  msQuietSinceCanonGrowth: number;
  msBacklogLag: number | null;
  tentativeTailUtf16BeforeStep: number;
  steppedBoundaryUtf16BeforeMonotoneClamp: number;
} {
  const locked = st.lockedCommittedFinalOriginal;
  const prevBoundary = st.visibleCommittedBoundary;
  const prevDomText = committedSpan.textContent ?? "";

  if (basicMorsyUrgentImmediateCommittedAppend) {
    st.morsyCanonPromotionLockedLen = locked.length;
    st.morsyCanonPromotionQuietSinceMs = nowMs;
    st.morsyCanonPromotionBacklogAnchorMs = null;
    st.visibleCommittedBoundary = locked.length;

    if (prevDomText === locked) {
      syncTrialHetznerMergedOriginalFromCommittedSpan(committedSpan);
      return {
        promoted: false,
        promoteReason: "none",
        boundaryBeforeUtf16: prevBoundary,
        boundaryAfterUtf16: st.visibleCommittedBoundary,
        idleNeedMsSuggested: 0,
        msQuietSinceCanonGrowth: 0,
        msBacklogLag: null,
        tentativeTailUtf16BeforeStep: 0,
        steppedBoundaryUtf16BeforeMonotoneClamp: locked.length,
      };
    }

    let delta = "";
    if (locked.startsWith(prevDomText) && locked.length >= prevDomText.length) {
      delta = locked.slice(prevDomText.length);
    }

    let domWriteKind: "append_incremental_locked" | "full_reconcile_mismatch_fallback";
    if (delta.length > 0) {
      appendDataLockedOnly(committedSpan, delta, locked);
      domWriteKind = "append_incremental_locked";
      if (committedOrigDomIntegrityTraceEnabled()) {
        emitCommittedOrigDomMutation({
          source: "paintMorsyUrgentCanonAppendCommittedOriginalsVisibleDom/appendDataLockedOnly",
          integrityMode: "append_incremental_locked",
          span: committedSpan,
          prevText: prevDomText,
          nextText: locked,
          lockedCanonFull: locked,
          visibleBoundaryUtf16: st.visibleCommittedBoundary,
          note: `deltaUtf16=${delta.length}`,
        });
      }
    } else {
      reconcileCommittedTextNodeFromLockedString(committedSpan, locked);
      domWriteKind = "full_reconcile_mismatch_fallback";
      if (committedOrigDomIntegrityTraceEnabled()) {
        emitCommittedOrigDomMutation({
          source:
            "paintMorsyUrgentCanonAppendCommittedOriginalsVisibleDom/reconcileCommittedTextNodeFromLockedString",
          integrityMode: "reconcile_full_locked_mismatch_fallback",
          span: committedSpan,
          prevText: prevDomText,
          nextText: locked,
          lockedCanonFull: locked,
          visibleBoundaryUtf16: st.visibleCommittedBoundary,
          note: "dom_not_compatible_prefix_with_locked",
        });
      }
    }
    const nextDomPeek = committedSpan.textContent ?? "";
    if (committedOrigDomIntegrityTraceEnabled()) {
      emitCommittedOrigDomOrchestration({
        phase: "boundary_projection_meta",
        source: "paintMorsyUrgentCanonAppendCommittedOriginalsVisibleDom",
        lockedCanonUtf16Len: locked.length,
        visibleBoundaryUtf16: st.visibleCommittedBoundary,
        prevDomUtf16Len: prevDomText.length,
        nextDomUtf16Len: nextDomPeek.length,
        shortened: nextDomPeek.length < prevDomText.length,
        divergesFromLockedCanonPrefix:
          nextDomPeek.length > 0 && !locked.startsWith(nextDomPeek),
        detail: {
          boundaryBeforeUtf16: prevBoundary,
          boundaryAfterUtf16: st.visibleCommittedBoundary,
          immediateBasicMorsyUrgent: true,
          promoted: false,
          promoteReason: "none",
          domWriteKind,
          deltaUtf16: delta.length,
        },
      });
    }

    syncTrialHetznerMergedOriginalFromCommittedSpan(committedSpan);
    return {
      promoted: false,
      promoteReason: "none",
      boundaryBeforeUtf16: prevBoundary,
      boundaryAfterUtf16: st.visibleCommittedBoundary,
      idleNeedMsSuggested: 0,
      msQuietSinceCanonGrowth: 0,
      msBacklogLag: null,
      tentativeTailUtf16BeforeStep: 0,
      steppedBoundaryUtf16BeforeMonotoneClamp: locked.length,
    };
  }

  const stepRes = stepVisibleCommittedBoundaryUtf16({
    locked,
    boundaryUtf16: prevBoundary,
    scratch: {
      lockedLenTracked: st.morsyCanonPromotionLockedLen,
      quietSinceMs: st.morsyCanonPromotionQuietSinceMs,
      backlogAnchorMs: st.morsyCanonPromotionBacklogAnchorMs,
    },
    nowMs,
  });
  st.morsyCanonPromotionLockedLen = stepRes.scratch.lockedLenTracked;
  st.morsyCanonPromotionQuietSinceMs = stepRes.scratch.quietSinceMs;
  st.morsyCanonPromotionBacklogAnchorMs = stepRes.scratch.backlogAnchorMs;
  st.visibleCommittedBoundary = monotoneVisibleCommittedBoundaryUtf16({
    prevBoundaryUtf16: prevBoundary,
    steppedBoundaryUtf16: stepRes.boundaryUtf16,
    lockedLenUtf16: locked.length,
  });
  const visiblePrefix = locked.slice(0, st.visibleCommittedBoundary);
  const noopProjection =
    prevBoundary === st.visibleCommittedBoundary && prevDomText === visiblePrefix;
  if (noopProjection) {
    syncTrialHetznerMergedOriginalFromCommittedSpan(committedSpan);
    return {
      promoted: stepRes.promoted,
      promoteReason: stepRes.promoteReason,
      boundaryBeforeUtf16: prevBoundary,
      boundaryAfterUtf16: st.visibleCommittedBoundary,
      idleNeedMsSuggested: stepRes.idleNeedMsSuggested,
      msQuietSinceCanonGrowth: stepRes.msQuietSinceCanonGrowth,
      msBacklogLag: stepRes.msBacklogLag,
      tentativeTailUtf16BeforeStep: stepRes.tentativeTailLenUtf16,
      steppedBoundaryUtf16BeforeMonotoneClamp: stepRes.boundaryUtf16,
    };
  }
  projectCommittedOriginalsVisibleUtf16(committedSpan, visiblePrefix);
  if (committedOrigDomIntegrityTraceEnabled()) {
    emitCommittedOrigDomMutation({
      source: "paintMorsyUrgentCanonAppendCommittedOriginalsVisibleDom/projectCommittedOriginalsVisibleUtf16",
      integrityMode: "project_visible_prefix",
      span: committedSpan,
      prevText: prevDomText,
      nextText: visiblePrefix,
      lockedCanonFull: locked,
      visibleBoundaryUtf16: st.visibleCommittedBoundary,
    });
    emitCommittedOrigDomOrchestration({
      phase: "boundary_projection_meta",
      source: "paintMorsyUrgentCanonAppendCommittedOriginalsVisibleDom",
      lockedCanonUtf16Len: locked.length,
      visibleBoundaryUtf16: st.visibleCommittedBoundary,
      prevDomUtf16Len: prevDomText.length,
      nextDomUtf16Len: visiblePrefix.length,
      shortened: visiblePrefix.length < prevDomText.length,
      divergesFromLockedCanonPrefix: visiblePrefix.length > 0 && !locked.startsWith(visiblePrefix),
      detail: {
        boundaryBeforeUtf16: prevBoundary,
        boundaryAfterUtf16: st.visibleCommittedBoundary,
        promoted: stepRes.promoted,
        promoteReason: stepRes.promoteReason,
        idleNeedMsSuggested: stepRes.idleNeedMsSuggested,
        msQuietSinceCanonGrowth: stepRes.msQuietSinceCanonGrowth,
        msBacklogLag: stepRes.msBacklogLag,
        tentativeTailUtf16BeforeStep: stepRes.tentativeTailLenUtf16,
        steppedBoundaryUtf16BeforeMonotoneClamp: stepRes.boundaryUtf16,
      },
    });
  }
  syncTrialHetznerMergedOriginalFromCommittedSpan(committedSpan);
  return {
    promoted: stepRes.promoted,
    promoteReason: stepRes.promoteReason,
    boundaryBeforeUtf16: prevBoundary,
    boundaryAfterUtf16: st.visibleCommittedBoundary,
    idleNeedMsSuggested: stepRes.idleNeedMsSuggested,
    msQuietSinceCanonGrowth: stepRes.msQuietSinceCanonGrowth,
    msBacklogLag: stepRes.msBacklogLag,
    tentativeTailUtf16BeforeStep: stepRes.tentativeTailLenUtf16,
    steppedBoundaryUtf16BeforeMonotoneClamp: stepRes.boundaryUtf16,
  };
}

function clearMorsyIsolatedSemanticUiTimers(st: BubbleTransState | null | undefined): void {
  if (!st || st.morsyVisibleNfThrottleTimer == null) return;
  window.clearTimeout(st.morsyVisibleNfThrottleTimer);
  st.morsyVisibleNfThrottleTimer = null;
}

/** Basic · Morsy Urgent plan (UI: continuous flow, no Speaker N badges, optional stacked layout). */
function isBasicMorsyUrgentPlan(planTypeLower: string): boolean {
  return planTypeLower.trim().toLowerCase() === "morsy-urgent";
}

/** Plans hard-routed to chunk-v2 Soniox native translation (no external MT fetch path). */
function planForcesChunkV2Soniox(planTypeLower: string): boolean {
  const p = planTypeLower.trim().toLowerCase();
  return (
    p === "basic-hetzner" ||
    p === "professional-libre" ||
    p === "trial-openai"
  );
}

/** Immediate committed-original DOM append — no `visibleCommittedBoundary` lag (morsy-urgent + Hetzner canon STT). */
function canonImmediateCommittedAppend(planTypeLower: string): boolean {
  const p = planTypeLower.trim();
  return isBasicMorsyUrgentPlan(p) || planUsesHetznerCanonStreamingStt(p);
}

/** Basic · Legacy 2 — transcription-only tier (canonAppendWs STT; no translation). */
function isLegacy2Plan(planTypeLower: string): boolean {
  return planTypeLower.trim().toLowerCase() === "legacy2";
}

/** Canon-append-ws plans share the fast live bridge (52ms debounce + single-flight queue). Morsy keeps its own direction + server SKU. */
function planUsesLegacyCanonTranslationBridge(planTypeLower: string): boolean {
  return planUsesCanonAppendWsStt(planTypeLower);
}

/**
 * Strict final-vs-NF separation for the committed original column **`target.textContent`** contract.
 * For **`morsy-intercall-isolated-experiment`** this is **`true`** (urgent sandbox segment mode implies strict separation).
 * Lab toggle does **not** affect originals routing — **`{@link experimentMorsyUrgentIntercallOrchestration}`** is translation/cadence only.
 */
function morsyEffectiveStrictOriginalFinalSeparation(
  _planLower: string,
  segmentMode: SegmentBehaviorMode,
  _morsyIntercallOrchestrationLab: boolean,
): boolean {
  return morsyIntercallSandboxStrictOriginalFinalSeparation(segmentMode);
}

/** First punctuated Arabic/Latin/CJK sentence in a live-band remainder (`morsy-intercall-isolated-experiment`). */
const MORSY_SEMANTIC_ARABIC_FREEZE_SENTENCE_HEAD_RE =
  /^(.{8,}?[.!?؟。！？])(?:\s+([\s\S]*))?$/u;

/** Arabic / multilingual EOS-style marks for punctuation-stability timing ({@link arabicSemanticClauseFreezeStabilityMs}). */
const MORSY_SEMANTIC_ARABIC_TAIL_PUNCT_STABLE_RE = /[.!?؟。！？...،؛]\s*$/u;

/** Align stability window with translator cadence — ArabicEOS + English monotone hint (frontend only). */
function arabicSemanticClauseFreezeStabilityMs(englishCollapsed: string, arabicSentence: string): number {
  const wNow = Math.max(countWords(arabicSentence), countWords(englishCollapsed));
  let ms = MORSY_SEMANTIC_STABILITY_BASE_MS;
  const arTail = arabicSentence.trimEnd();
  if (MORSY_SEMANTIC_ARABIC_TAIL_PUNCT_STABLE_RE.test(arTail)) {
    return Math.max(MORSY_SEMANTIC_STABILITY_MIN_MS, ms - MORSY_SEMANTIC_PUNCT_STABILITY_DISCOUNT_MS);
  }
  if (endsWithSemanticClausePunctuation(englishCollapsed)) {
    return Math.max(MORSY_SEMANTIC_STABILITY_MIN_MS, ms - MORSY_SEMANTIC_PUNCT_STABILITY_DISCOUNT_MS);
  }
  if (wNow >= MORSY_SEMANTIC_UNSTABLE_TAIL_MIN_WORDS) ms += MORSY_SEMANTIC_LONG_UNPUNCTUATED_TAIL_ADD_MS;
  return ms;
}

function arabicLiveRemainderLeadingPunctuatedSentence(remainder: string): { sentence: string; rest: string } | null {
  const t = remainder.trimStart();
  const m = MORSY_SEMANTIC_ARABIC_FREEZE_SENTENCE_HEAD_RE.exec(t);
  if (!m?.[1]) return null;
  const sentence = m[1].trimEnd();
  const rest = (m[2] ?? "").trimStart();
  if (sentence.length < 8 || countWords(sentence) < 2) return null;
  return { sentence, rest };
}

function clearMorsySemanticArabicFreezePending(state: BubbleTransState): void {
  state.morsySemanticFreezePendingClauseCollapsed = "";
  state.morsySemanticFreezePendingSinceMs = 0;
  state.morsySemanticFreezePendingBaselineFinalTok = -1;
}

function appendMorsySemanticArabicClauseToStable(state: BubbleTransState, clause: string): void {
  const stable = state.transStableEl;
  const root = state.transTextEl;
  if (!stable) return;
  const c = clause.trim();
  if (!c.length) return;
  const prev = (stable.textContent ?? "").trim();
  const combined = prev ? `${prev} ${c}` : c;
  applyTranslationTypographyCore(root, stable, combined);
}

function maybeFreezeOneMorsySemanticArabicClause(
  state: BubbleTransState,
  englishCollapsed: string,
  remainder: string,
): string {
  const extracted = arabicLiveRemainderLeadingPunctuatedSentence(remainder);
  if (!extracted) return remainder;

  const { sentence, rest } = extracted;
  const sentCc = collapseWs(sentence);
  const now = Date.now();
  const ftNow = state.finalTokensSeen;

  if (sentCc !== state.morsySemanticFreezePendingClauseCollapsed) {
    state.morsySemanticFreezePendingClauseCollapsed = sentCc;
    state.morsySemanticFreezePendingSinceMs = now;
    state.morsySemanticFreezePendingBaselineFinalTok = ftNow;
    return remainder;
  }

  if (ftNow <= state.morsySemanticFreezePendingBaselineFinalTok) return remainder;

  const stabMs = arabicSemanticClauseFreezeStabilityMs(englishCollapsed.trim(), sentence);
  if (now - state.morsySemanticFreezePendingSinceMs < stabMs) return remainder;

  appendMorsySemanticArabicClauseToStable(state, sentence);
  clearMorsySemanticArabicFreezePending(state);
  return rest;
}

/**
 * Incrementally promotes leading punctuated Arabic **clauses** from the reconciled live tail into **`transStableEl`**
 * when clauses are punctuation-/meaning-terminated, monotone-English-aligned, timed out, and Soniox finals advanced —
 * `{@link morsy-intercall-isolated-experiment}` translation column only (orchestration; no backend / STT change).
 */
function morsyDrainSemanticArabicClauseFreezes(
  state: BubbleTransState,
  englishExtendMonotone: boolean,
  englishHintCollapsed: string,
  mergedLiveRemainder: string,
): string {
  if (!state.transStableEl || !state.transLiveEl) return mergedLiveRemainder;
  if (!englishExtendMonotone) {
    clearMorsySemanticArabicFreezePending(state);
    return mergedLiveRemainder;
  }

  let rem = mergedLiveRemainder;
  for (let i = 0; i < 6; i++) {
    const next = maybeFreezeOneMorsySemanticArabicClause(state, englishHintCollapsed, rem);
    if (next === rem) break;
    rem = next;
  }
  return rem;
}

/** Morsy isolated experiment + stable translation tail dual span only (see `{@link morsyUrgentUsesStableTranslationTail}`). */
function morsyIsolatedArabicLivePaintRemainder(
  state: BubbleTransState,
  opts: {
    englishCollapsed: string;
    fullArabic: string;
  },
): string {
  const stablePlain = (state.transStableEl?.textContent ?? "").trim();
  const prevLive = (state.transLiveEl?.textContent ?? "").trim();

  let nextRemainder = translationArabicStableWordStripRemainder(stablePlain, opts.fullArabic);

  const engOld = state.morsyArabicAccumLastEnglishCollapsed;
  const engNew = opts.englishCollapsed;
  const englishExtendMonotone =
    engOld.length === 0 ||
    engNew === engOld ||
    (engNew.length >= engOld.length && engNew.startsWith(engOld));

  let mergedRemainder = translationMergeArabicLiveRemainderPreservePrefix(
    prevLive,
    nextRemainder,
    englishExtendMonotone,
  );
  mergedRemainder = morsyDrainSemanticArabicClauseFreezes(
    state,
    englishExtendMonotone,
    engNew,
    mergedRemainder,
  );

  state.morsyArabicAccumLastEnglishCollapsed = engNew;
  return mergedRemainder;
}

/** Intercall experiment (dual-span): each live repaint clears stable; final promotes to stable and clears tail. */
function applyTranslationForBubbleState(
  state: BubbleTransState,
  newTranslation: string,
  kind: "live" | "final",
): void {
  const root = state.transTextEl;
  const stable = state.transStableEl;
  const live = state.transLiveEl;
  if (!stable || !live) {
    applyTranslationTypography(root, newTranslation);
    return;
  }
  if (kind === "live") {
    stable.textContent = "";
    stable.removeAttribute("lang");
    stable.className = `${CLS.transText} min-w-0`;
    applyTranslationTypographyCore(root, live, newTranslation);
  } else {
    live.textContent = "";
    live.removeAttribute("lang");
    live.className = `${CLS.transText} min-w-0 opacity-90`;
    applyTranslationTypographyCore(root, stable, newTranslation);
  }
}

/**
 * **Morsy Urgent / isolated mode only**: live updates mutate **live** span only — stable finalized text stays put.
 * Final responses write the full finalized string into **stable** and clear **live**.
 */
function applyTranslationForMorsyStableTail(
  state: BubbleTransState,
  newTranslation: string,
  kind: "live" | "final",
): void {
  const root = state.transTextEl;
  const stable = state.transStableEl;
  const live = state.transLiveEl;
  if (!stable || !live) {
    applyTranslationTypography(root, newTranslation);
    return;
  }
  if (kind === "live") {
    applyTranslationTypographyCore(root, live, newTranslation);
    return;
  }
  live.textContent = "";
  live.removeAttribute("lang");
  live.className = `${CLS.transText} min-w-0 opacity-90`;
  applyTranslationTypographyCore(root, stable, newTranslation);
}

/** Routes dual-span paint: Morsy stable+tail vs legacy Intercall (clears stable on each live paint). */
function applyTranslationDualSpanForSegmentMode(
  state: BubbleTransState,
  newTranslation: string,
  kind: "live" | "final",
  segmentMode: SegmentBehaviorMode,
): void {
  const stable = state.transStableEl;
  const live = state.transLiveEl;
  if (!stable || !live) {
    applyTranslationTypography(state.transTextEl, newTranslation);
    return;
  }
  const useStableTail = morsyUrgentUsesStableTranslationTail(segmentMode);
  if (useStableTail) {
    applyTranslationForMorsyStableTail(state, newTranslation, kind);
    return;
  }
  applyTranslationForBubbleState(state, newTranslation, kind);
}

type TranslationTriggerReason = "segment_finalize" | "early_hint" | "language_passthrough";

type TranslationDiag = {
  callCount: number;
  estimatedTokensTotal: number;
  perSegmentCalls: Map<string, number>;
  callTimestampsMs: number[];
  lastInputMeta: { segmentId: string; chars: number; words: number } | null;
  redundantCalls: number;
};

export type UseTranscriptionOptions = {
  /** Fired when finalized transcript/translation lines are appended for admin live view (debounce in parent). */
  onAdminSnapshotBuffersUpdated?: () => void;
  /** When false, skips OpenAI translation calls and shows an off-state hint in the translation column. */
  translationEnabled?: boolean;
  /** Controls how the translation column looks when translation is disabled. */
  translationUiMode?: "upsell" | "hidden";
  /** See `{@link SegmentBehaviorMode}`. Workspace selects `morsy-intercall-isolated-experiment` only for Basic · Morsy Urgent. */
  segmentBehaviorMode?: SegmentBehaviorMode;
  /**
   * Server `plan_type` (lowercased in parent). Used with {@link segmentBehaviorMode} to gate Basic · Morsy Urgent
   * isolated original-column orchestration only — does not affect other tiers.
   */
  planType?: string;
  /**
   * Parent keeps this ref in sync with server `minutesUsedToday` / `dailyLimitMinutes` so the worklet can
   * stop as soon as in-flight PCM reaches the daily cap (ahead of the 30s heartbeat).
   */
  dailyCapRef?: MutableRefObject<{ minutesUsedToday: number; dailyLimitMinutes: number } | null>;
  /** Called after `stop()` finishes (any reason — manual stop, inactivity, daily cap, errors). */
  onRecordingStopped?: () => void;
  /**
   * When true (workspace default for signed-in users), tightens **translation** guards: skip live updates
   * into `finalizing`/closed segments (`dispatchTranslation`, debounced paths, clientSeq).
   *
   * For the **original-column** transcript, segment-id keyed final-queue behavior (see
   * {@link morsyUrgentTranscriptSegmentGuards}) is gated on `segmentBoundaryGuards || morsyUrgentTranscriptSegmentGuards`:
   * guests / `?diag_segment_guards=0` fall back to the historical looser finals path unless the Morsy experiment is on.
   */
  segmentBoundaryGuards?: boolean;
  /**
   * Basic · Morsy Urgent only (workspace): enables strengthened **original-column** bookkeeping so late finals
   * target the correct segment (`segmentStateByIdRef`, queued `segmentId`, frozen-row drops in {@link flushFinalTextRenderQueue})
   * even under boundary races — without changing translation routing beyond what {@link segmentBoundaryGuards} already does.
   */
  morsyUrgentTranscriptSegmentGuards?: boolean;
  /**
   * Basic · Morsy Urgent only: Intercall-style orchestration (cadence tuning, grace window); optional UX lab.
   * OpenAI routing hint flag is governed by {@link morsyUrgentTranslateAttachOpenAiExperiment}.
   */
  experimentMorsyUrgentIntercallOrchestration?: boolean;
  /**
   * When true, POST /translate includes `experimentalBasicMorsyOpenAiOnly` (with `BASIC_MORSY_OPENAI_EXPERIMENT=1`),
   * for operational correlation. Translation access no longer depends on this.
   */
  morsyUrgentTranslateAttachOpenAiExperiment?: boolean;
  /** Basic · Morsy Urgent only: isolated minimal OpenAI translation experiment. */
  experimentMorsyBasicCleanTranslation?: boolean;
  /** Basic · Morsy Urgent only: append-only chunk translation (no whole-row retranslation). */
  experimentMorsyUrgentChunkTranslationV2?: boolean;
  /**
   * Basic · Morsy Urgent only: POST /translate `experimentalMorsyIntercallEmbeddedEnglishPrompt`
   * (live embedded-English prompt block). Independent of {@link experimentMorsyUrgentIntercallOrchestration}.
   */
  experimentMorsyIntercallEmbeddedEnglishPrompt?: boolean;
  /**
   * Title text of the browser tab being mirrored. Read on heartbeat only.
   * Does not change capture, speech, or translation.
   */
  tabTitleRef?: MutableRefObject<string | null>;
};

// ── Hook ───────────────────────────────────────────────────────────────────────
/**
 * One browser tab/mount = one hook instance: refs and DOM rows are not shared across users or sessions.
 * Translation engine (OpenAI vs machine) is chosen server-side per authenticated user on each request.
 */
export function useTranscription(isAdmin = false, options?: UseTranscriptionOptions) {
  /** Live preview: first dispatch after enough finals + words, then every N words (not every Soniox frame). Tuned for earlier first paint without extra final polish passes. */
  const EARLY_HINT_MIN_WORDS = 8;
  const LIVE_PREVIEW_WORD_STEP = 6;
  const isAdminRef = useRef(isAdmin);
  useEffect(() => { isAdminRef.current = isAdmin; }, [isAdmin]);

  const onAdminSnapshotBuffersUpdatedRef = useRef<(() => void) | undefined>(undefined);
  onAdminSnapshotBuffersUpdatedRef.current = options?.onAdminSnapshotBuffersUpdated;
  const tabTitleRefFromParent = useRef<MutableRefObject<string | null> | undefined>(undefined);
  tabTitleRefFromParent.current = options?.tabTitleRef;

  const translationUiModeRef = useRef<"upsell" | "hidden">(options?.translationUiMode ?? "upsell");
  useEffect(() => {
    translationUiModeRef.current = options?.translationUiMode ?? "upsell";
  }, [options?.translationUiMode]);
  const segmentBehaviorModeRef = useRef<SegmentBehaviorMode>(
    options?.segmentBehaviorMode ?? "morsy-urgent-cbf",
  );
  useEffect(() => {
    segmentBehaviorModeRef.current = options?.segmentBehaviorMode ?? "morsy-urgent-cbf";
  }, [options?.segmentBehaviorMode]);
  const planTypeRef = useRef((options?.planType ?? "").toLowerCase());
  useEffect(() => {
    planTypeRef.current = (options?.planType ?? "").toLowerCase();
  }, [options?.planType]);
  /** Keep refs aligned before layout/effects (`/me` can populate plan after mount). Gates read refs at emission time only. */
  planTypeRef.current = (options?.planType ?? "").toLowerCase();
  segmentBehaviorModeRef.current = options?.segmentBehaviorMode ?? "morsy-urgent-cbf";
  const segmentBoundaryGuardsRef = useRef(options?.segmentBoundaryGuards ?? false);
  useEffect(() => {
    segmentBoundaryGuardsRef.current = options?.segmentBoundaryGuards ?? false;
  }, [options?.segmentBoundaryGuards]);
  const morsyUrgentTranscriptSegmentGuardsRef = useRef(options?.morsyUrgentTranscriptSegmentGuards ?? false);
  useEffect(() => {
    morsyUrgentTranscriptSegmentGuardsRef.current = options?.morsyUrgentTranscriptSegmentGuards ?? false;
  }, [options?.morsyUrgentTranscriptSegmentGuards]);

  const transcriptSegmentIsolationConfigured =
    Boolean(options?.segmentBoundaryGuards ?? false) ||
    Boolean(options?.morsyUrgentTranscriptSegmentGuards ?? false);

  /** Deterministic SONIOX-only path (Basic · Morsy Urgent + canonAppendWs; opt-out LS `…canon_ws_engine=0`). */
  const pureSttIsolationActive = gateCanonAppendWsIsolatedRebuild({
    planTypeLower: (options?.planType ?? "").toLowerCase().trim(),
    segmentBehaviorMode: options?.segmentBehaviorMode ?? "morsy-urgent-cbf",
    transcriptSegmentIsolationEnabled: transcriptSegmentIsolationConfigured,
  });

  const translationEnabledRef = useRef(options?.translationEnabled ?? true);
  useEffect(() => {
    translationEnabledRef.current = options?.translationEnabled ?? true;
  }, [options?.translationEnabled]);

  const [canonIntercallLayoutStacked, setCanonIntercallLayoutStackedState] = useState(
    () => readMorsySemanticLayoutPreferredStacked(),
  );

  const experimentMorsyUrgentIntercallRef = useRef(options?.experimentMorsyUrgentIntercallOrchestration ?? false);
  useEffect(() => {
    experimentMorsyUrgentIntercallRef.current = options?.experimentMorsyUrgentIntercallOrchestration ?? false;
  }, [options?.experimentMorsyUrgentIntercallOrchestration]);

  const morsyUrgentAttachOpenAiExperimentRef = useRef(
    options?.morsyUrgentTranslateAttachOpenAiExperiment ?? false,
  );
  useEffect(() => {
    morsyUrgentAttachOpenAiExperimentRef.current = options?.morsyUrgentTranslateAttachOpenAiExperiment ?? false;
  }, [options?.morsyUrgentTranslateAttachOpenAiExperiment]);
  const experimentMorsyBasicCleanTranslationRef = useRef(
    options?.experimentMorsyBasicCleanTranslation ?? false,
  );
  experimentMorsyBasicCleanTranslationRef.current =
    options?.experimentMorsyBasicCleanTranslation ?? false;

  const experimentMorsyUrgentChunkTranslationV2Ref = useRef(
    options?.experimentMorsyUrgentChunkTranslationV2 ?? false,
  );
  experimentMorsyUrgentChunkTranslationV2Ref.current =
    options?.experimentMorsyUrgentChunkTranslationV2 ?? false;

  const experimentMorsyIntercallEmbeddedEnglishPromptRef = useRef(
    options?.experimentMorsyIntercallEmbeddedEnglishPrompt ?? false,
  );
  useEffect(() => {
    experimentMorsyIntercallEmbeddedEnglishPromptRef.current =
      options?.experimentMorsyIntercallEmbeddedEnglishPrompt ?? false;
  }, [options?.experimentMorsyIntercallEmbeddedEnglishPrompt]);

  function openAiLegacy2CleanTranslationActive(): boolean {
    return (
      planUsesOpenAiLegacy2CleanTranslation(planTypeRef.current) &&
      !morsyUsesCleanTranslationExperiment() &&
      !morsyUsesChunkTranslationV2Experiment()
    );
  }

  /** trial-hetzner translation uses basic machine MT dispatch — not the isolated clean stack. */
  function trialHetznerCleanTranslationActive(): boolean {
    return false;
  }

  /** trial-openai clean — shared client dispatch only; trial-hetzner uses basic machine MT. */
  function canonTrialCleanTranslationActive(): boolean {
    return openAiLegacy2CleanTranslationActive() || trialHetznerCleanTranslationActive();
  }

  /**
   * A↔B pair lock: lang C (outside chosen pair) → copy original into translation column (no MT).
   * Trial clean stacks + Morsy Clean MT experiment (Chunk V2 uses frozen-row gate in executeCanonFrozenRowTranslationImpl).
   */
  function canonPathUsesThirdLanguagePassthrough(): boolean {
    return canonTrialCleanTranslationActive() || usesCleanMtTranslationStack();
  }

  function trialCanonFetchOpts(): { trialHetznerCleanTranslation?: true } {
    return trialHetznerCleanTranslationActive()
      ? { trialHetznerCleanTranslation: true as const }
      : {};
  }

  function morsySendsEmbeddedEnglishLivePrompt(): boolean {
    return false;
  }

  function morsyUrgentEmbeddedEnglishFetchOpts() {
    return morsySendsEmbeddedEnglishLivePrompt()
      ? ({ experimentalMorsyIntercallEmbeddedEnglishPrompt: true as const })
      : {};
  }

  function morsyUsesCleanTranslationExperiment(): boolean {
    return (
      isBasicMorsyUrgentPlan(planTypeRef.current) &&
      experimentMorsyBasicCleanTranslationRef.current &&
      !experimentMorsyUrgentChunkTranslationV2Ref.current
    );
  }

  /** OpenAI tiers + explicit Clean MT experiment — shared live translation dispatch. */
  function usesCleanMtTranslationStack(): boolean {
    return morsyUsesCleanTranslationExperiment() || openAiLegacy2CleanTranslationActive();
  }

  /**
   * Clean canon stacks (OpenAI Clean MT, Morsy Clean MT): stable-source fetch + locked-prefix live reconcile.
   * trial-hetzner uses basic machine MT paint (same as basic-hetzner).
   */
  function canonCleanStackLiveReconcile(): boolean {
    return usesCleanMtTranslationStack();
  }

  function morsyUsesChunkTranslationV2Experiment(): boolean {
    if (planForcesChunkV2Soniox(planTypeRef.current)) return true;
    return (
      isBasicMorsyUrgentPlan(planTypeRef.current) &&
      experimentMorsyUrgentChunkTranslationV2Ref.current
    );
  }

  const dailyCapRef = options?.dailyCapRef;
  const onRecordingStoppedRef = useRef<(() => void) | undefined>(undefined);
  onRecordingStoppedRef.current = options?.onRecordingStopped;

  const [isRecording,   setIsRecording]   = useState(false);
  const [micLevel,      setMicLevel]      = useState(0);
  const [error,         setError]         = useState<string | null>(null);
  const [translationServiceError, setTranslationServiceError] = useState<string | null>(null);
  const [audioInfo,     setAudioInfo]     = useState<string>("");
  const [hasTranscript, setHasTranscript] = useState(false);
  const [sessionId,     setSessionId]     = useState<number | null>(null);
  /** True for the full `start()` path (not just token/session HTTP) so the UI cannot re-enable Start mid-setup. */
  const [startBusy, setStartBusy] = useState(false);
  const [glossaryAppliedFlash, setGlossaryAppliedFlash] = useState<{
    count: number;
    sampleTerms: string[];
  } | null>(null);
  const glossaryFlashTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const glossaryNotifyRef = useRef<(terms: string[]) => void>(() => {});
  const bumpGlossaryApplied = useCallback((terms: string[]) => {
    if (!terms.length) return;
    if (glossaryFlashTimerRef.current) {
      clearTimeout(glossaryFlashTimerRef.current);
      glossaryFlashTimerRef.current = null;
    }
    setGlossaryAppliedFlash({
      count: terms.length,
      sampleTerms: terms.slice(0, 5),
    });
    glossaryFlashTimerRef.current = setTimeout(() => {
      setGlossaryAppliedFlash(null);
      glossaryFlashTimerRef.current = null;
    }, 4500);
  }, []);
  glossaryNotifyRef.current = bumpGlossaryApplied;

  const canonWsIsolationEngineRef = useRef<CanonAppendWsIsolatedRuntime | null>(null);
  const canonWsIsolationRecordingRef = useRef(false);
  /** Soniox API key for the active session — used to restart STT on mid-session language change. */
  const sonioxSessionApiKeyRef = useRef<string | null>(null);
  const sonioxRtUrlRef = useRef<string | null>(null);
  /** True once a deterministic canon session mounted — snapshots read engine lines until cleared. */
  const canonWsSnapshotFromEngineRef = useRef(false);
  const canonRowTranslateSeqRef = useRef(new Map<string, number>());
  const scanMorsyCanonBlankFrozenTranslationsRef = useRef<(() => void) | null>(null);
  const dispatchCanonFrozenRowTranslationRef = useRef<(payload: CanonFrozenRowPayload) => void>(() => {});
  const dispatchCanonStableGrowRef = useRef<(payload: CanonRowDualBufferPayload) => void>(() => {});
  const dispatchCanonVolatilePulseRef = useRef<(payload: CanonRowDualBufferPayload) => void>(() => {});
  const dispatchCanonTrialLiveGrowRef = useRef<(payload: CanonRowDualBufferPayload) => void>(() => {});
  const dispatchCanonTrialEndpointFlushRef = useRef<(payload: CanonRowDualBufferPayload) => void>(() => {});
  const dispatchCanonActiveRowTranslationFlushRef = useRef<(payload: CanonRowDualBufferPayload) => void>(() => {});
  const dispatchMorsyChunkV2StableGrowRef = useRef<(payload: CanonRowDualBufferPayload) => void>(() => {});
  const dispatchMorsyChunkV2LivePreviewRef = useRef<(payload: CanonRowDualBufferPayload) => void>(() => {});
  const dispatchMorsyChunkV2EndpointFlushRef = useRef<(payload: CanonRowDualBufferPayload) => void>(() => {});
  const chunkV2GlossaryEntriesRef = useRef<ChunkV2GlossaryEntry[]>([]);
  /** Stable call site for engine hooks (defined later in this hook). */
  const applyChunkV2FinalGlossaryPostProcessRef = useRef<
    (translationText: string, committedOriginal: string, rowSourceLanguage: string) => string
  >((translationText) => translationText);
  const executeMorsyChunkV2TranslationRef = useRef<(
    payload: CanonRowDualBufferPayload,
    opts: { mode: "stable" | "live" | "endpoint"; firstChunk?: boolean; debounceFlush?: boolean },
  ) => void>(() => {});
  const chunkV2LastPaintByRowRef = useRef(new Map<string, {
    committedTranslation: string;
    renderedTranslation: string;
  }>());
  const prevActiveRowIdRef = useRef<string | null>(null);
  /** Chat-style latch: glued to tail *before* canon DOM growth (same as Trial/Hetzner `transcriptWsTailHintRef`). */
  const canonWsTailFollowLatchRef = useRef(true);

  type CanonRowTranslationState = {
    locked: boolean;
    stableSeq: number;
    volatileSeq: number;
    stableAbort: AbortController | null;
    volatileAbort: AbortController | null;
    stableDebounceTimer: ReturnType<typeof setTimeout> | null;
    lastStableDispatched: string;
    lastVolatileDispatched: string;
    lastPendingStable: string;
    lastPendingVisible: string;
    lastPendingLang?: string;
    /** Full source last covered by a successful final translate on row freeze. */
    lastFinalSource: string;
  };
  const canonRowTransRef = useRef(new Map<string, CanonRowTranslationState>());

  type CanonTrialRowTranslationState = {
    locked: boolean;
    liveInFlight: boolean;
    liveAbort: AbortController | null;
    pendingLiveSource: string | null;
    pendingLivePayload: CanonRowDualBufferPayload | null;
    debounceTimer: ReturnType<typeof setTimeout> | null;
    maxWaitTimer: ReturnType<typeof setTimeout> | null;
    lastDispatchedSource: string;
    lastPreviewWordsSent: number;
    lastPreviewCharsSent: number;
    earlyHintSent: boolean;
    lastFinalSource: string;
    lastPendingLang?: string;
    /** Basic · Morsy Urgent: Soniox finals covered by locked translation prefix. */
    lockedStableSource: string;
    lockedTranslationPrefix: string;
    /** Chunk V2 append-only translation buffers. */
    committedSource: string;
    committedTranslation: string;
    liveSource: string;
    liveTranslation: string;
    chunkInFlight: boolean;
    chunkAbort: AbortController | null;
    chunkPendingStable: boolean;
    chunkPendingLive: boolean;
    chunkPendingEndpoint: boolean;
    chunkPendingForceWatchdog: boolean;
    /** Set after endpoint flush synced committedSource to stable (frozen uses pendingDelta only). */
    chunkEndpointFinalized: boolean;
    chunkPendingPayload: CanonRowDualBufferPayload | null;
    chunkStableDebounceTimer: ReturnType<typeof setTimeout> | null;
    chunkStableMaxWaitTimer: ReturnType<typeof setTimeout> | null;
    chunkLiveDebounceTimer: ReturnType<typeof setTimeout> | null;
    chunkLiveMaxWaitTimer: ReturnType<typeof setTimeout> | null;
    lastStablePreviewWordsSent: number;
    lastStablePreviewCharsSent: number;
    lastLivePreviewWordsSent: number;
    lastLivePreviewCharsSent: number;
    chunkStableEarlyHintSent: boolean;
    chunkLiveEarlyHintSent: boolean;
    chunkAccumStartTs: number;
    lastCommitTs: number;
    chunkQueueEnqueuedAt: number;
    chunkWatchdogTimer: ReturnType<typeof setTimeout> | null;
    chunkAccumTimeoutTimer: ReturnType<typeof setTimeout> | null;
    /** Bumped when endpoint/final starts — stale live responses must not paint over finals. */
    liveFetchGeneration: number;
    endpointFinalInFlight: boolean;
  };
  const canonTrialRowTransRef = useRef(new Map<string, CanonTrialRowTranslationState>());
  /** While > 0, defer active-row live translate so frozen segments fill first. */
  const pendingFrozenTranslationsRef = useRef(0);
  /** Serial frozen queue — Chunk V2 parity under fast back-and-forth (avoids API stampede + blank rows). */
  type MorsyCanonFrozenQueueItem = { payload: CanonFrozenRowPayload; force: boolean };
  const morsyCanonFrozenQueueRef = useRef<MorsyCanonFrozenQueueItem[]>([]);
  const morsyCanonFrozenQueueDrainingRef = useRef(false);
  const morsyCanonFrozenQueuedIdsRef = useRef(new Set<string>());
  const morsyCanonFrozenRetryCountRef = useRef(new Map<string, number>());
  const morsyCanonBackfillLastMsRef = useRef(0);
  const MORSY_CANON_FROZEN_MAX_BACKFILL_RETRIES = 6;
  const trialOpenAiConcurrentTranslationsRef = useRef(0);
  const TRIAL_OPENAI_MAX_CONCURRENT = 2;

  const clearCanonRowTranslationTimers = useCallback(() => {
    for (const st of canonRowTransRef.current.values()) {
      if (st.stableDebounceTimer !== null) {
        clearTimeout(st.stableDebounceTimer);
        st.stableDebounceTimer = null;
      }
      st.stableAbort?.abort();
      st.stableAbort = null;
      st.volatileAbort?.abort();
      st.volatileAbort = null;
    }
    canonRowTransRef.current.clear();
    for (const st of canonTrialRowTransRef.current.values()) {
      if (st.debounceTimer !== null) {
        clearTimeout(st.debounceTimer);
        st.debounceTimer = null;
      }
      if (st.maxWaitTimer !== null) {
        clearTimeout(st.maxWaitTimer);
        st.maxWaitTimer = null;
      }
      st.liveAbort?.abort();
      st.liveAbort = null;
      st.liveInFlight = false;
      st.pendingLiveSource = null;
      st.pendingLivePayload = null;
      if (st.chunkStableDebounceTimer !== null) {
        clearTimeout(st.chunkStableDebounceTimer);
        st.chunkStableDebounceTimer = null;
      }
      if (st.chunkStableMaxWaitTimer !== null) {
        clearTimeout(st.chunkStableMaxWaitTimer);
        st.chunkStableMaxWaitTimer = null;
      }
      if (st.chunkLiveDebounceTimer !== null) {
        clearTimeout(st.chunkLiveDebounceTimer);
        st.chunkLiveDebounceTimer = null;
      }
      if (st.chunkLiveMaxWaitTimer !== null) {
        clearTimeout(st.chunkLiveMaxWaitTimer);
        st.chunkLiveMaxWaitTimer = null;
      }
      if (st.chunkWatchdogTimer !== null) {
        clearTimeout(st.chunkWatchdogTimer);
        st.chunkWatchdogTimer = null;
      }
      if (st.chunkAccumTimeoutTimer !== null) {
        clearTimeout(st.chunkAccumTimeoutTimer);
        st.chunkAccumTimeoutTimer = null;
      }
      st.chunkAbort?.abort();
      st.chunkAbort = null;
      st.chunkInFlight = false;
      st.chunkPendingStable = false;
      st.chunkPendingLive = false;
      st.chunkPendingEndpoint = false;
      st.chunkPendingForceWatchdog = false;
      st.chunkPendingPayload = null;
    }
    canonTrialRowTransRef.current.clear();
    canonRowTranslateSeqRef.current.clear();
    pendingFrozenTranslationsRef.current = 0;
    morsyCanonFrozenQueueRef.current = [];
    morsyCanonFrozenQueueDrainingRef.current = false;
    morsyCanonFrozenQueuedIdsRef.current.clear();
    morsyCanonFrozenRetryCountRef.current.clear();
    morsyCanonBackfillLastMsRef.current = 0;
  }, []);

  const pauseCanonTrialLiveForFrozenPriority = useCallback((onlyRowId?: string) => {
    for (const [rowId, st] of canonTrialRowTransRef.current.entries()) {
      if (st.locked) continue;
      if (onlyRowId !== undefined && rowId !== onlyRowId) continue;
      if (st.debounceTimer !== null) {
        clearTimeout(st.debounceTimer);
        st.debounceTimer = null;
      }
      if (st.maxWaitTimer !== null) {
        clearTimeout(st.maxWaitTimer);
        st.maxWaitTimer = null;
      }
      st.pendingLiveSource = null;
      st.pendingLivePayload = null;
      st.liveAbort?.abort();
      st.liveAbort = null;
    }
  }, []);

  /** Hetzner canon STT plans — serial frozen queue + blank-bubble backfill (matches trial-hetzner reliability). */
  function morsyUrgentCanonLivePathNow(): boolean {
    return planUsesHetznerCanonStreamingStt(planTypeRef.current);
  }

  const getCanonTrialRowTransState = useCallback((rowId: string): CanonTrialRowTranslationState => {
    let st = canonTrialRowTransRef.current.get(rowId);
    if (!st) {
      st = {
        locked: false,
        liveInFlight: false,
        liveAbort: null,
        pendingLiveSource: null,
        pendingLivePayload: null,
        debounceTimer: null,
        maxWaitTimer: null,
        lastDispatchedSource: "",
        lastPreviewWordsSent: 0,
        lastPreviewCharsSent: 0,
        earlyHintSent: false,
        lastFinalSource: "",
        lastPendingLang: undefined,
        lockedStableSource: "",
        lockedTranslationPrefix: "",
        committedSource: "",
        committedTranslation: "",
        liveSource: "",
        liveTranslation: "",
        chunkInFlight: false,
        chunkAbort: null,
        chunkPendingStable: false,
        chunkPendingLive: false,
        chunkPendingEndpoint: false,
        chunkPendingForceWatchdog: false,
        chunkEndpointFinalized: false,
        chunkPendingPayload: null,
        chunkStableDebounceTimer: null,
        chunkStableMaxWaitTimer: null,
        chunkLiveDebounceTimer: null,
        chunkLiveMaxWaitTimer: null,
        lastStablePreviewWordsSent: 0,
        lastStablePreviewCharsSent: 0,
        lastLivePreviewWordsSent: 0,
        lastLivePreviewCharsSent: 0,
        chunkStableEarlyHintSent: false,
        chunkLiveEarlyHintSent: false,
        chunkAccumStartTs: 0,
        lastCommitTs: 0,
        chunkQueueEnqueuedAt: 0,
        chunkWatchdogTimer: null,
        chunkAccumTimeoutTimer: null,
        liveFetchGeneration: 0,
        endpointFinalInFlight: false,
      };
      canonTrialRowTransRef.current.set(rowId, st);
    }
    return st;
  }, []);

  const getCanonRowTransState = useCallback((rowId: string): CanonRowTranslationState => {
    let st = canonRowTransRef.current.get(rowId);
    if (!st) {
      st = {
        locked: false,
        stableSeq: 0,
        volatileSeq: 0,
        stableAbort: null,
        volatileAbort: null,
        stableDebounceTimer: null,
        lastStableDispatched: "",
        lastVolatileDispatched: "",
        lastPendingStable: "",
        lastPendingVisible: "",
        lastPendingLang: undefined,
        lastFinalSource: "",
      };
      canonRowTransRef.current.set(rowId, st);
    }
    return st;
  }, []);

  const paintCanonRowTranslationIfAllowed = useCallback((
    rowId: string,
    text: string,
    opts?: { force?: boolean },
  ) => {
    const st = getCanonRowTransState(rowId);
    const trialSt = getCanonTrialRowTransState(rowId);
    if ((st.locked || trialSt.locked) && !opts?.force) return;
    const trimmed = text.trim();
    const eng = canonWsIsolationEngineRef.current;
    if (!eng) return;
    const current = eng.getRowTranslation(rowId).trim();
    if (!trimmed.length && current.length) return;
    if (trimmed === current) return;
    const rtlBidiPaint = canonCleanStackLiveReconcile() && isRtlTranslationText(trimmed);
    if (rtlBidiPaint) {
      eng.setRowTranslationPrefixLive(rowId, trimmed, "", { rtlBidiPaint: true });
    } else {
      eng.setRowTranslation(rowId, trimmed);
    }
  }, [getCanonRowTransState, getCanonTrialRowTransState]);

  const paintMorsyCanonLiveRowTranslation = useCallback((
    rowId: string,
    stableSource: string,
    visibleSource: string,
    fullTranslation: string,
  ) => {
    const trialSt = getCanonTrialRowTransState(rowId);
    if (trialSt.locked) return;
    const eng = canonWsIsolationEngineRef.current;
    if (!eng) return;
    const trimmed = fullTranslation.trim();
    if (
      trimmed.length > 0 &&
      looksLikeUntranslatedCopy(visibleSource, trimmed)
    ) {
      paintCanonRowTranslationIfAllowed(rowId, trimmed);
      return;
    }
    const applied = applyMorsyCanonLiveTranslationPaint(
      {
        lockedStableSource: trialSt.lockedStableSource,
        lockedTranslationPrefix: trialSt.lockedTranslationPrefix,
      },
      stableSource,
      visibleSource,
      fullTranslation,
    );
    trialSt.lockedStableSource = applied.prefixState.lockedStableSource;
    trialSt.lockedTranslationPrefix = applied.prefixState.lockedTranslationPrefix;
    const current = eng.getRowTranslation(rowId).trim();
    if (!applied.composed.length && current.length) return;
    if (applied.composed === current) return;
    const rtlBidiPaint = canonCleanStackLiveReconcile() && isRtlTranslationText(applied.composed);
    eng.setRowTranslationPrefixLive(rowId, applied.locked, applied.live, { rtlBidiPaint });
  }, [getCanonTrialRowTransState, paintCanonRowTranslationIfAllowed]);

  const paintMorsyCanonFinalRowTranslation = useCallback((
    rowId: string,
    finalSource: string,
    finalTranslation: string,
  ) => {
    const trialSt = getCanonTrialRowTransState(rowId);
    const trimmed = finalTranslation.trim();
    const eng = canonWsIsolationEngineRef.current;
    if (!eng) return;
    const current = eng.getRowTranslation(rowId).trim();
    if (!trimmed.length && current.length) return;
    if (trimmed === current) return;
    const finalized = finalizeMorsyCanonTranslationPrefix(finalSource, trimmed);
    trialSt.lockedStableSource = finalized.lockedStableSource;
    trialSt.lockedTranslationPrefix = finalized.lockedTranslationPrefix;
    const rtlBidiPaint = canonCleanStackLiveReconcile() && isRtlTranslationText(trimmed);
    if (rtlBidiPaint) {
      eng.setRowTranslationPrefixLive(rowId, trimmed, "", { rtlBidiPaint: true });
    } else {
      eng.setRowTranslation(rowId, trimmed);
    }
  }, [getCanonTrialRowTransState]);

  const paintMorsyChunkV2Row = useCallback((
    rowId: string,
    committedTranslation: string,
    liveTranslation: string,
    paintSource = "paintMorsyChunkV2Row",
    opts?: { allowWhenLocked?: boolean },
  ) => {
    const trialSt = getCanonTrialRowTransState(rowId);
    if (trialSt.locked && !opts?.allowWhenLocked) return;
    const eng = canonWsIsolationEngineRef.current;
    if (!eng) return;
    const committed = committedTranslation.trim();
    const live = liveTranslation.trim();
    const current = eng.getRowTranslation(rowId).trim();
    const composed = committed && live ? `${committed} ${live}` : committed || live;
    if (!composed.length && current.length) return;
    if (composed === current) return;

    const prevPaint = chunkV2LastPaintByRowRef.current.get(rowId);
    const prevCommitted = (prevPaint?.committedTranslation ?? trialSt.committedTranslation).trim();
    if (committed.length < prevCommitted.length) return;
    // Never shorten visible translation unless committed grew (append-only paint).
    if (composed.length < current.length && committed.length <= prevCommitted.length) return;

    logChunkV2VisualRegression({
      rowId,
      source: paintSource,
      previousCommittedTranslation: prevPaint?.committedTranslation ?? trialSt.committedTranslation,
      nextCommittedTranslation: committed,
      nextLiveTranslation: live,
      previousRenderedTranslation: prevPaint?.renderedTranslation ?? current,
      nextRenderedTranslation: composed,
    });

    const rtlBidiPaint =
      morsyUsesChunkTranslationV2Experiment() && shouldMorsyChunkV2BidiPaint(composed);
    eng.setRowTranslationPrefixLive(rowId, committed, live, { rtlBidiPaint });
    chunkV2LastPaintByRowRef.current.set(rowId, {
      committedTranslation: committed,
      renderedTranslation: composed,
    });
  }, [getCanonTrialRowTransState]);

  const clearCanonRowTranslation = useCallback((rowId: string) => {
    const eng = canonWsIsolationEngineRef.current;
    if (!eng) return;
    if (eng.getRowTranslation(rowId).length === 0) return;
    eng.setRowTranslation(rowId, "");
  }, []);

  const lockCanonRowTranslation = useCallback((rowId: string) => {
    const st = getCanonRowTransState(rowId);
    st.locked = true;
    if (st.stableDebounceTimer !== null) {
      clearTimeout(st.stableDebounceTimer);
      st.stableDebounceTimer = null;
    }
    st.stableAbort?.abort();
    st.stableAbort = null;
    st.volatileAbort?.abort();
    st.volatileAbort = null;

    const trialSt = getCanonTrialRowTransState(rowId);
    trialSt.locked = true;
    if (trialSt.debounceTimer !== null) {
      clearTimeout(trialSt.debounceTimer);
      trialSt.debounceTimer = null;
    }
    if (trialSt.maxWaitTimer !== null) {
      clearTimeout(trialSt.maxWaitTimer);
      trialSt.maxWaitTimer = null;
    }
    trialSt.liveAbort?.abort();
    trialSt.liveAbort = null;
    trialSt.liveInFlight = false;
    trialSt.pendingLiveSource = null;
    trialSt.pendingLivePayload = null;
    if (trialSt.chunkStableDebounceTimer !== null) {
      clearTimeout(trialSt.chunkStableDebounceTimer);
      trialSt.chunkStableDebounceTimer = null;
    }
    if (trialSt.chunkStableMaxWaitTimer !== null) {
      clearTimeout(trialSt.chunkStableMaxWaitTimer);
      trialSt.chunkStableMaxWaitTimer = null;
    }
    if (trialSt.chunkLiveDebounceTimer !== null) {
      clearTimeout(trialSt.chunkLiveDebounceTimer);
      trialSt.chunkLiveDebounceTimer = null;
    }
    if (trialSt.chunkLiveMaxWaitTimer !== null) {
      clearTimeout(trialSt.chunkLiveMaxWaitTimer);
      trialSt.chunkLiveMaxWaitTimer = null;
    }
    if (trialSt.chunkWatchdogTimer !== null) {
      clearTimeout(trialSt.chunkWatchdogTimer);
      trialSt.chunkWatchdogTimer = null;
    }
    if (trialSt.chunkAccumTimeoutTimer !== null) {
      clearTimeout(trialSt.chunkAccumTimeoutTimer);
      trialSt.chunkAccumTimeoutTimer = null;
    }
    trialSt.chunkAbort?.abort();
    trialSt.chunkAbort = null;
    trialSt.chunkInFlight = false;
    trialSt.chunkPendingStable = false;
    trialSt.chunkPendingLive = false;
    trialSt.chunkPendingEndpoint = false;
    trialSt.chunkPendingForceWatchdog = false;
    trialSt.chunkPendingPayload = null;
    trialSt.endpointFinalInFlight = false;
    trialSt.liveFetchGeneration += 1;
  }, [getCanonRowTransState, getCanonTrialRowTransState]);

  const setCanonIntercallLayoutStacked = useCallback((stacked: boolean) => {
    writeMorsySemanticLayoutPreferredStacked(stacked);
    setCanonIntercallLayoutStackedState(stacked);
    canonWsIsolationEngineRef.current?.setLayoutMode(stacked ? "stacked" : "side-by-side");
  }, []);

  useEffect(() => {
    canonWsIsolationEngineRef.current = new CanonAppendWsIsolatedRuntime();
    canonWsIsolationEngineRef.current.setLayoutMode(
      readMorsySemanticLayoutPreferredStacked() ? "stacked" : "side-by-side",
    );
    canonWsIsolationEngineRef.current.setHooks({
      onVisualTick: () => {
        if (shouldPauseWorkspaceDomPaint()) return;
        const alive =
          canonWsIsolationRecordingRef.current || canonWsSnapshotFromEngineRef.current;
        const eng = canonWsIsolationEngineRef.current;
        if (!alive || !eng) return;
        setHasTranscript(eng.peekHasRenderableText());
        if (morsyUsesChunkTranslationV2Experiment()) {
          const rows = eng.getTranscriptProjection().rows;
          for (const row of rows) {
            const originalForGlossary = row.finalized
              ? row.committedText.trim()
              : `${row.committedText} ${row.liveText}`.trim();
            if (!originalForGlossary.length) continue;

            const baseTx = (
              row.translationText ??
              eng.getRowTranslation(row.row_id) ??
              ""
            ).trim();
            const painted = applyChunkV2FinalGlossaryPostProcessRef.current(
              baseTx,
              originalForGlossary,
              row.language ?? detectedLangRef.current,
            );
            if (!painted.length && !baseTx.length) continue;
            paintCanonRowTranslationIfAllowed(row.row_id, painted, {
              force: row.finalized,
            });
          }
          // Track the active row ID — do NOT clear translation on transition.
          // The frozen-row paint (dispatchMorsyChunkV2EndpointFlush / onRowFrozen)
          // writes the final translation; clearing here would race and wipe it.
          const currentActiveId = rows.find(r => !r.finalized)?.row_id ?? null;
          prevActiveRowIdRef.current = currentActiveId;
        }
        scanMorsyCanonBlankFrozenTranslationsRef.current?.();
      },
      onActiveRowStableGrow: (payload) => {
        if (planUsesLegacyCanonTranslationBridge(planTypeRef.current)) {
          if (morsyUsesChunkTranslationV2Experiment()) {
            dispatchMorsyChunkV2StableGrowRef.current(payload);
          } else {
            dispatchCanonTrialLiveGrowRef.current(payload);
          }
        }
      },
      onActiveRowVolatilePulse: (payload) => {
        if (!planUsesLegacyCanonTranslationBridge(planTypeRef.current)) return;
        if (morsyUsesChunkTranslationV2Experiment()) {
          dispatchMorsyChunkV2LivePreviewRef.current(payload);
          return;
        }
        // Morsy canon: stable-only live (matches Chunk V2 — no volatile grey retrains).
        if (morsyUrgentCanonLivePathNow()) return;
        dispatchCanonTrialLiveGrowRef.current(payload);
      },
      onActiveRowTranslationFlush: (payload) => {
        if (planUsesLegacyCanonTranslationBridge(planTypeRef.current)) {
          if (morsyUsesChunkTranslationV2Experiment()) {
            dispatchMorsyChunkV2EndpointFlushRef.current(payload);
          } else {
            dispatchCanonTrialEndpointFlushRef.current(payload);
          }
        }
      },
      onRowFrozen: (payload) => {
        dispatchCanonFrozenRowTranslationRef.current(payload);
      },
      onBeforeDomPaint: () => {
        if (!canonWsIsolationRecordingRef.current) return;
        const panel = containerRef.current?.parentElement ?? null;
        canonWsTailFollowLatchRef.current = transcriptScrollerGluedBeforeGrowth(panel);
      },
      onAfterDomPaint: () => {
        if (!canonWsIsolationRecordingRef.current) return;
        if (shouldPauseWorkspaceDomPaint()) return;
        scrollPanelFnRef.current?.(false, "canon_ws", canonWsTailFollowLatchRef.current);
      },
    });
    return () => {
      canonWsIsolationRecordingRef.current = false;
      canonWsIsolationEngineRef.current?.stopSoniox();
      canonWsIsolationEngineRef.current = null;
    };
  }, []);

  function canonWsIsolationGateNow(): boolean {
    return gateCanonAppendWsIsolatedRebuild({
      planTypeLower: planTypeRef.current.trim(),
      segmentBehaviorMode: segmentBehaviorModeRef.current,
      transcriptSegmentIsolationEnabled:
        segmentBoundaryGuardsRef.current || morsyUrgentTranscriptSegmentGuardsRef.current,
    });
  }

  const audioCtxRef  = useRef<AudioContext | null>(null);
  const wsRef        = useRef<WebSocket | null>(null);
  const workletRef   = useRef<AudioWorkletNode | null>(null);
  const streamsRef   = useRef<MediaStream[]>([]);
  const isRecRef     = useRef(false);
  const startInFlightRef = useRef(false);
  const sessionIdRef = useRef<number | null>(null);
  const startTimeRef = useRef<number>(0);
  /** PCM sample-seconds sent toward Soniox (mono @ TARGET_RATE) — used for daily limits, not wall clock. */
  const audioPcmSecondsRef = useRef(0);

  // ── Direct-to-DOM transcript refs ─────────────────────────────────────────
  const containerRef       = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    installWorkspaceSelectionPaintDeferral();
  }, []);
  /** Filled each render — lets early declarations (flush queue) call the latest sticky-tail snap safely. */
  const scrollPanelFnRef   = useRef<
    (
      force?: boolean,
      src?: Exclude<TranscriptScrollPanelSource, "force">,
      followPreGrowth?: boolean | undefined,
    ) => void
  >(null);
  /** Coalesce streaming `scrollPanel(false, …)` into one geometry read per animation frame after layout settles. */
  const scrollFollowRafRef = useRef<number>(0);
  const scrollFollowDeferredSrcRef = useRef<Exclude<TranscriptScrollPanelSource, "force">>("bubble");
  /** Merged RAF payload: sticky-before-growth intent (Chat-style latch); omitted ⇒ post-layout epsilon only in core. */
  const scrollFollowDeferredStickyRef = useRef<boolean | undefined>(undefined);
  /** Basic · Morsy Urgent: last geometry fingerprint applied after a **`followPreGrowth === true`** RAF tail-follow (suppress idle rescheduling). */
  const morsyUrgentStickyTrueTailScrollDedupeFingerprintRef = useRef<string>("");
  /**
   * While handling one synchronous Soniox `onmessage` turn: glued-to-tail before any of this tick’s transcript DOM churn
   * (bubble close + NF + queued finals). `null` = not in WS paint. Cleared in `finally` so async timeouts remeasure glue.
   */
  const transcriptWsTailHintRef = useRef<boolean | null>(null);
  /** True when viewport sits within TRANSCRIPT_TAIL_STICK_EPS_PX of scroll bottom (“following live”). */
  const [tailFollowPinnedUi, setTailFollowPinnedUi] = useState(true);

  const syncTailFollowUiFromScroller = useCallback((scrollEl?: HTMLElement | null) => {
    const el = scrollEl ?? containerRef.current?.parentElement ?? null;
    if (!el) return;
    setTailFollowPinnedUi(transcriptScrollDistanceFromBottom(el) <= TRANSCRIPT_TAIL_STICK_EPS_PX);
  }, []);
  const currentSpeakerRef = useRef<string | undefined>(undefined);
  const lastSpeakerSpeechTokenAtMsRef = useRef<number>(0);
  const pendingSpeakerSwitchRef = useRef<PendingSpeakerSwitchProvisional | null>(null);
  /** PCM chunks while WebSocket is still CONNECTING — avoids dropped audio and Soniox timeouts. */
  const pcmBacklogRef     = useRef<ArrayBuffer[]>([]);
  const activeBubbleRef   = useRef<HTMLSpanElement | null>(null);  // final-text span
  const activeBubbleNFRef = useRef<HTMLSpanElement | null>(null);  // NF span
  const finalCountRef     = useRef(0);
  const detectedLangRef      = useRef<string>("en");
  // The user's selected language pair {a, b}. Per-segment target is computed
  // dynamically: if detected matches b → translate to a; otherwise translate to b.
  const langPairRef       = useRef<{ a: string; b: string }>({ a: "en", b: "ar" });

  const applyChunkV2FinalGlossaryPostProcess = useCallback((
    translationText: string,
    committedOriginal: string,
    rowSourceLanguage: string,
  ): string => {
    const pair = langPairRef.current;
    return applyGlossaryPostProcess(
      translationText.trim(),
      chunkV2GlossaryEntriesRef.current,
      {
        originalText: committedOriginal,
        rowSourceLanguage,
        langA: pair.a,
        langB: pair.b,
      },
    );
  }, []);
  applyChunkV2FinalGlossaryPostProcessRef.current = applyChunkV2FinalGlossaryPostProcess;

  const clearChunkV2GlossaryState = useCallback(() => {
    chunkV2GlossaryEntriesRef.current = [];
    canonWsIsolationEngineRef.current?.setChunkV2GlossaryTerms([]);
  }, []);

  const loadAndApplyChunkV2Glossary = useCallback(async (
    langA: string,
    langB: string,
    sessionApiKey: string,
  ): Promise<void> => {
    const entries = await fetchChunkV2GlossaryForPair(langA, langB);
    if (sonioxSessionApiKeyRef.current !== sessionApiKey) return;
    chunkV2GlossaryEntriesRef.current = entries;
    canonWsIsolationEngineRef.current?.setChunkV2GlossaryTerms(
      chunkV2GlossaryToSonioxTerms(entries),
    );
  }, []);

  // Mid-session glossary edits: refresh client force entries immediately (Soniox
  // translation_terms still need a session restart / pair change to update upstream).
  useEffect(() => {
    const onGlossaryChanged = () => {
      if (!isRecRef.current || !canonWsIsolationRecordingRef.current) return;
      if (!morsyUsesChunkTranslationV2Experiment()) return;
      const apiKey = sonioxSessionApiKeyRef.current;
      if (!apiKey) return;
      const pair = langPairRef.current;
      void loadAndApplyChunkV2Glossary(pair.a, pair.b, apiKey);
    };
    window.addEventListener(GLOSSARY_CHANGED_EVENT, onGlossaryChanged);
    return () => window.removeEventListener(GLOSSARY_CHANGED_EVENT, onGlossaryChanged);
  }, [loadAndApplyChunkV2Glossary]);

  const styleUpgradedRef  = useRef(false);

  // ── Per-bubble translation state ───────────────────────────────────────────
  // Each call to createBubble creates a fresh BubbleTransState. Closures in
  // dispatchTranslation capture it — so old bubbles' in-flight requests stay
  // bound to their own element and can never bleed into a new bubble.
  const activeBubbleStateRef = useRef<BubbleTransState | null>(null);

  // ── Translation polling refs ───────────────────────────────────────────────
  // liveBufferRef: segment text seen so far (finals + NF). Updated every onmessage.
  const liveBufferRef        = useRef<string>("");
  /** Last `lockedCommittedFinalOriginal.length` sampled for canon-visible telemetry (growth since prior frame). */
  const morsyCanonVisibleTraceLastLockedUtf16Ref = useRef(0);
  /** OpenAI-path schedule debounce; Intercall experiment uses {@link INTERCALL_OPENAI_LIVE_DEBOUNCE_MS}. */
  const OPENAI_LIVE_DEBOUNCE_MS = 300;
  const openaiLiveDebounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const openaiLiveDebouncePayloadRef = useRef<{ text: string; lang: string; segmentId: string } | null>(
    null,
  );
  const dispatchTranslationRef = useRef<
    (
      text: string,
      lang: string,
      isFinal?: boolean,
      options?: {
        lockOnFinal?: boolean;
        skipOpenAiLiveDebounce?: boolean;
        suppressEarlyHardFinal?: boolean;
      },
      segmentIdLock?: string,
    ) => void
  >(() => {});
  // setInterval handle.
  const finalRenderTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const finalRenderQueueRef = useRef<Array<{ target: HTMLSpanElement; text: string; segmentId?: string }>>([]);
  /** Resolve BubbleTransState by segment id for flush-queue guards (OpenAI path only). */
  const segmentStateByIdRef = useRef<Map<string, BubbleTransState>>(new Map());
  const segmentSeqRef = useRef(0);
  const translationDiagRef = useRef<TranslationDiag>({
    callCount: 0,
    estimatedTokensTotal: 0,
    perSegmentCalls: new Map(),
    callTimestampsMs: [],
    lastInputMeta: null,
    redundantCalls: 0,
  });

  /** Trailing debounce for live translate API (coalesces WS bursts). MT path uses a short window; Morsy Intercall uses {@link INTERCALL_LIVE_TRANSLATION_DEBOUNCE_MS}. */
  const LIVE_TRANSLATION_DEBOUNCE_MS = 52;
  const liveTranslationDebounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const liveTranslationDebouncePayloadRef = useRef<{
    text: string;
    lang: string;
    segmentId: string;
  } | null>(null);

  /** Intercall: closed segment ids (ordering) for debugging / future row-level policy; not used in prod path. */
  const intercallFinalizedSegmentIdsRef = useRef<string[]>([]);
  const intercallEndpointGraceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  /** Morsy isolated: live-preview semantic pacing only (gates + trailing debounce before `dispatchTranslation`). */
  const morsySemanticLiveArmRef = useRef({
    boundSegmentId: "",
    lastNorm: "",
    stableSinceMs: null as number | null,
    trailingTimer: null as ReturnType<typeof setTimeout> | null,
    lastDispatchedNorm: "",
    lastDispatchedWords: 0,
    lastDispatchedFinalTokensSeen: 0,
  });

  const flushMorsySemanticIsolatedVisibleNf = useCallback(
    (st: BubbleTransState, hardRewrite: boolean): boolean => {
      void hardRewrite;
      const nfEl = activeBubbleNFRef.current;
      if (!nfEl || !nfEl.isConnected) return false;
      const candidateRaw = st.morsyVisibleNfStagingPaint ?? "";
      const prevCommitted = st.morsyVisibleNfCommittedPaint;
      runWorkspaceDomMutation(() => {
        nfEl.textContent = candidateRaw;
      });
      st.morsyVisibleNfCommittedPaint = candidateRaw;
      st.lastRenderedNfPaint = candidateRaw;
      return prevCommitted !== candidateRaw;
    },
    [],
  );

  const scheduleMorsySemanticIsolatedNfPaint = useCallback(
    (st: BubbleTransState | null | undefined, hardRewrite: boolean) => {
      if (
        !st ||
        !morsyIsolatedSemanticPresentationEnabled({
          planTypeLower: planTypeRef.current.trim(),
          segmentBehaviorMode: segmentBehaviorModeRef.current,
        })
      ) {
        return;
      }
      const nfEl = activeBubbleNFRef.current;
      if (!nfEl || !nfEl.isConnected) return;
      if (st.morsyVisibleNfThrottleTimer != null) {
        window.clearTimeout(st.morsyVisibleNfThrottleTimer);
        st.morsyVisibleNfThrottleTimer = null;
      }
      if (hardRewrite) {
        flushMorsySemanticIsolatedVisibleNf(st, true);
        return;
      }
      const segCapture = st.segmentId;
      const delay = morsyIsolatedVisibleNfDebounceMs(st.morsyVisibleNfStagingPaint ?? "");
      const id = window.setTimeout(() => {
        const stNow = activeBubbleStateRef.current;
        const el = activeBubbleNFRef.current;
        if (stNow?.segmentId === segCapture) {
          stNow.morsyVisibleNfThrottleTimer = null;
        }
        if (!stNow || stNow.segmentId !== segCapture || !el?.isConnected) return;
        flushMorsySemanticIsolatedVisibleNf(stNow, false);
      }, delay);
      st.morsyVisibleNfThrottleTimer = id;
    },
    [flushMorsySemanticIsolatedVisibleNf],
  );

  const cancelOpenAiLiveDebounce = useCallback(() => {
    if (openaiLiveDebounceTimerRef.current !== null) {
      clearTimeout(openaiLiveDebounceTimerRef.current);
      openaiLiveDebounceTimerRef.current = null;
    }
    openaiLiveDebouncePayloadRef.current = null;
    if (liveTranslationDebounceTimerRef.current !== null) {
      clearTimeout(liveTranslationDebounceTimerRef.current);
      liveTranslationDebounceTimerRef.current = null;
    }
    liveTranslationDebouncePayloadRef.current = null;
    if (intercallEndpointGraceTimerRef.current !== null) {
      clearTimeout(intercallEndpointGraceTimerRef.current);
      intercallEndpointGraceTimerRef.current = null;
    }
    clearMorsyIsolatedSemanticUiTimers(activeBubbleStateRef.current);
    const mos = morsySemanticLiveArmRef.current;
    if (mos.trailingTimer !== null) {
      clearTimeout(mos.trailingTimer);
      mos.trailingTimer = null;
    }
  }, []);

  const scheduleDebouncedLiveTranslation = useCallback((text: string, lang: string, segmentId: string) => {
    if (canonWsIsolationGateNow()) {
      return;
    }
    liveTranslationDebouncePayloadRef.current = { text, lang, segmentId };
    if (liveTranslationDebounceTimerRef.current !== null) {
      clearTimeout(liveTranslationDebounceTimerRef.current);
    }
    liveTranslationDebounceTimerRef.current = setTimeout(() => {
      liveTranslationDebounceTimerRef.current = null;
      const p = liveTranslationDebouncePayloadRef.current;
      if (!p) return;
      if (!isRecRef.current) return;
      const st = activeBubbleStateRef.current;
      if (
        !st ||
        st.segmentId !== p.segmentId ||
        st.translationLocked ||
        st.finalizing ||
        (segmentBoundaryGuardsRef.current && st.isClosed)
      ) {
        return;
      }
      const freshText = liveBufferRef.current.trim();
      if (freshText.length < 3) return;
      const langNow = st.segmentSourceLang ?? detectedLangRef.current;
      dispatchTranslationRef.current(
        freshText,
        langNow,
        false,
        { skipOpenAiLiveDebounce: true },
        p.segmentId,
      );
    }, experimentMorsyUrgentIntercallRef.current ? INTERCALL_LIVE_TRANSLATION_DEBOUNCE_MS : LIVE_TRANSLATION_DEBOUNCE_MS);
  }, []);

  /**
   * Morsy isolated sandbox only: calmer live previews (NF stability + pause + light anti‑fragment +
   * trailing debounce). Continuity‑first — does not aggressively withhold partial interpreter chunks.
   * Ends like `scheduleDebouncedLiveTranslation` (`dispatchTranslation` + `skipOpenAiLiveDebounce`).
   */
  const morsyIntercallSandboxSemanticStabilizeLive = useCallback(
    (hintSource: string, wordsNow: number, segmentId: string, finalTokensSeen: number) => {
      if (canonWsIsolationGateNow()) {
        return;
      }
      const now = Date.now();
      const o = morsySemanticLiveArmRef.current;
      const lastSpokeMs = lastSpeakerSpeechTokenAtMsRef.current;
      const trimmed = hintSource.trim();

      if (o.boundSegmentId !== segmentId) {
        if (o.trailingTimer !== null) {
          clearTimeout(o.trailingTimer);
          o.trailingTimer = null;
        }
        o.boundSegmentId = segmentId;
        o.lastNorm = "";
        o.stableSinceMs = null;
        o.lastDispatchedNorm = "";
        o.lastDispatchedWords = 0;
        o.lastDispatchedFinalTokensSeen = 0;
      }

      const norm = collapseWs(hintSource);
      if (norm !== o.lastNorm) {
        o.lastNorm = norm;
        o.stableSinceMs = now;
        if (o.trailingTimer !== null) {
          clearTimeout(o.trailingTimer);
          o.trailingTimer = null;
        }
        return;
      }

      const hasPriorPreview = o.lastDispatchedNorm.length > 0;
      const materialFinalAdvance = isMaterialSonioxFinalAdvance(
        finalTokensSeen,
        o.lastDispatchedFinalTokensSeen,
        hasPriorPreview,
      );

      const wordDeltaSinceDispatch = wordsNow - o.lastDispatchedWords;
      if (!materialFinalAdvance && wordDeltaSinceDispatch < MORSY_SEMANTIC_MIN_WORD_DELTA_WITHOUT_FINAL) {
        return;
      }

      if (
        !materialFinalAdvance &&
        suppressNearDuplicateLivePreview(o.lastDispatchedNorm, norm, wordsNow, o.lastDispatchedWords)
      ) {
        return;
      }

      if (!materialFinalAdvance && withholdLivePreviewForUnresolvedThought(trimmed, wordsNow)) {
        return;
      }

      const needStableMs = effectiveSemanticStabilityMs(trimmed, wordsNow);
      const stableOk = o.stableSinceMs !== null && now - o.stableSinceMs >= needStableMs;
      const pauseOk =
        lastSpokeMs <= 0 || now - lastSpokeMs >= MORSY_SEMANTIC_PAUSE_MS;
      if (!stableOk || !pauseOk) {
        return;
      }

      if (o.trailingTimer !== null) {
        clearTimeout(o.trailingTimer);
      }

      const normAtArm = norm;
      o.trailingTimer = setTimeout(() => {
        o.trailingTimer = null;
        if (!isRecRef.current) return;
        const stNow = activeBubbleStateRef.current;
        if (
          !stNow ||
          stNow.segmentId !== segmentId ||
          stNow.translationLocked ||
          stNow.finalizing ||
          (segmentBoundaryGuardsRef.current && stNow.isClosed)
        ) {
          return;
        }
        const fresh = liveBufferRef.current.trim();
        if (fresh.length < 3) return;
        if (collapseWs(fresh) !== normAtArm) return;

        const langNow = stNow.segmentSourceLang ?? detectedLangRef.current;
        dispatchTranslationRef.current(fresh, langNow, false, { skipOpenAiLiveDebounce: true }, segmentId);
        o.lastDispatchedNorm = collapseWs(fresh);
        o.lastDispatchedWords = countWords(fresh);
        o.lastDispatchedFinalTokensSeen = stNow.finalTokensSeen;
      }, MORSY_SEMANTIC_TRAILING_DEBOUNCE_MS);
    },
    [],
  );

  const flushFinalTextRenderQueue = useCallback((stickyBeforeThisFlush?: boolean) => {
    const transcriptSegIsolationNow =
      segmentBoundaryGuardsRef.current || morsyUrgentTranscriptSegmentGuardsRef.current;
    const sonioxAppendOnlyCanon = morsyUrgentAppendOnlyTranscriptDomPath({
      planTypeLower: planTypeRef.current.trim(),
      segmentBehaviorMode: segmentBehaviorModeRef.current,
      transcriptSegIsolation: transcriptSegIsolationNow,
    });
    const canonDiscardQueue =
      sonioxAppendOnlyCanon &&
      morsyEffectiveStrictOriginalFinalSeparation(
        planTypeRef.current.trim(),
        segmentBehaviorModeRef.current,
        experimentMorsyUrgentIntercallRef.current,
      );
    if (canonDiscardQueue) {
      if (committedOrigDomIntegrityTraceEnabled()) {
        const ql = finalRenderQueueRef.current.length;
        emitCommittedOrigDomOrchestration({
          phase: "queue_cleared_discard_canon_append",
          source: "flushFinalTextRenderQueue/canonDiscardQueue",
          queueLenBefore: ql,
          queueLenAfter: 0,
        });
      }
      if (finalRenderTimerRef.current !== null) {
        clearTimeout(finalRenderTimerRef.current);
        finalRenderTimerRef.current = null;
      }
      const scrollParentCanon = containerRef.current?.parentElement ?? null;
      let preGlueCanon: boolean;
      if (stickyBeforeThisFlush !== undefined) preGlueCanon = stickyBeforeThisFlush;
      else if (transcriptWsTailHintRef.current !== null) preGlueCanon = transcriptWsTailHintRef.current;
      else preGlueCanon = transcriptScrollerGluedBeforeGrowth(scrollParentCanon);
      finalRenderQueueRef.current = [];
      scrollPanelFnRef.current?.(false, "flush_queue_empty_snap_if_sticky", preGlueCanon);
      return;
    }
    if (finalRenderTimerRef.current !== null) {
      clearTimeout(finalRenderTimerRef.current);
      finalRenderTimerRef.current = null;
    }
    const scrollParent = containerRef.current?.parentElement ?? null;
    let preGlue: boolean;
    if (stickyBeforeThisFlush !== undefined) preGlue = stickyBeforeThisFlush;
    else if (transcriptWsTailHintRef.current !== null) preGlue = transcriptWsTailHintRef.current;
    else preGlue = transcriptScrollerGluedBeforeGrowth(scrollParent);

    const q = finalRenderQueueRef.current;
    if (q.length === 0) {
      scrollPanelFnRef.current?.(false, "flush_queue_empty_snap_if_sticky", preGlue);
      return;
    }
    if (committedOrigDomIntegrityTraceEnabled()) {
      emitCommittedOrigDomOrchestration({
        phase: "flush_iteration_begin",
        source: "flushFinalTextRenderQueue",
        queueLenBefore: q.length,
        queueLenAfter: 0,
      });
    }
    finalRenderQueueRef.current = [];
    for (const item of q) {
      const { target, text, segmentId } = item;
      if (!target.isConnected) continue;
      const transcriptSegIsolation =
        segmentBoundaryGuardsRef.current || morsyUrgentTranscriptSegmentGuardsRef.current;
      let gateSt: BubbleTransState | undefined;
      if (transcriptSegIsolation && segmentId) {
        gateSt = segmentStateByIdRef.current.get(segmentId);
        if (!gateSt || gateSt.isClosed || gateSt.segmentId !== segmentId) continue;
      }

      const sonioxAppendOnlyCanonLoop = morsyUrgentAppendOnlyTranscriptDomPath({
        planTypeLower: planTypeRef.current.trim(),
        segmentBehaviorMode: segmentBehaviorModeRef.current,
        transcriptSegIsolation,
      });
      const isolatedOrchFlushBase = morsyIsolatedEnglishTranscriptOrchestrationEnabled({
        planTypeLower: planTypeRef.current,
        segmentBehaviorMode: segmentBehaviorModeRef.current,
      });
      const isolatedOrchFlush =
        isolatedOrchFlushBase &&
        (!isBasicMorsyUrgentPlan(planTypeRef.current) || experimentMorsyUrgentIntercallRef.current);
      const flushText = text;

      if (
        sonioxAppendOnlyCanonLoop &&
        transcriptSegIsolation &&
        gateSt !== undefined &&
        segmentId !== undefined &&
        gateSt.segmentId === segmentId
      ) {
        gateSt.lockedCommittedFinalOriginal += flushText;
        const nowFlushCanon = Date.now();
        if (committedOrigDomIntegrityTraceEnabled()) {
          emitCommittedOrigDomOrchestration({
            phase: "flush_iteration_begin",
            source: "flushFinalTextRenderQueue/canon_projection_item",
            segmentId: gateSt.segmentId,
            lockedCanonUtf16Len: gateSt.lockedCommittedFinalOriginal.length,
            visibleBoundaryUtf16: gateSt.visibleCommittedBoundary,
            detail: { appendedUtf16Len: flushText.length, kind: "canon_append_paint" },
          });
        }
        paintMorsyUrgentCanonAppendCommittedOriginalsVisibleDom(
          target,
          gateSt,
          nowFlushCanon,
          canonImmediateCommittedAppend(planTypeRef.current),
        );
        if (morsyIsolatedReconcileDiagEnabled()) {
          console.info("[morsy_isolated_reconcile]", {
            kind:           "flush_append_canon_visible_project",
            segmentId:      gateSt.segmentId,
            canonLenAfter:  gateSt.lockedCommittedFinalOriginal.length,
            visibleBoundary: gateSt.visibleCommittedBoundary,
            appendedLen:    flushText.length,
            appendedSnippet: flushText.length > 96 ? `${flushText.slice(0, 96)}…` : flushText,
          });
        }
      } else if (
        isolatedOrchFlush &&
        transcriptSegIsolation &&
        gateSt !== undefined &&
        segmentId !== undefined &&
        gateSt.segmentId === segmentId &&
        morsyEffectiveStrictOriginalFinalSeparation(
          planTypeRef.current.trim(),
          segmentBehaviorModeRef.current,
          experimentMorsyUrgentIntercallRef.current,
        ) &&
        !sonioxAppendOnlyCanonLoop
      ) {
        gateSt.lockedCommittedFinalOriginal += flushText;
        const prevDom = target.textContent ?? "";
        const lockedFull = gateSt.lockedCommittedFinalOriginal;
        target.textContent = lockedFull;
        if (committedOrigDomIntegrityTraceEnabled()) {
          emitCommittedOrigDomMutation({
            source: "flushFinalTextRenderQueue/legacy_isolated_full_locked_textContent",
            integrityMode: "legacy_flush_full_locked",
            span: target,
            prevText: prevDom,
            nextText: lockedFull,
            lockedCanonFull: lockedFull,
            visibleBoundaryUtf16: gateSt.visibleCommittedBoundary,
          });
        }
        if (morsyIsolatedReconcileDiagEnabled()) {
          console.info("[morsy_isolated_reconcile]", {
            kind:             "flush_append_canonical_dom",
            segmentId:        gateSt.segmentId,
            canonLenAfter:    gateSt.lockedCommittedFinalOriginal.length,
            appendedLen:      flushText.length,
            appendedSnippet:  flushText.length > 96 ? `${flushText.slice(0, 96)}…` : flushText,
          });
        }
      } else {
        const isoRescue =
          segmentBoundaryGuardsRef.current || morsyUrgentTranscriptSegmentGuardsRef.current;
        const bubbleStCanonRescue =
          gateSt ??
          (target === activeBubbleRef.current ? activeBubbleStateRef.current ?? undefined : undefined);

        const rescueCanonVisibleDom =
          target === activeBubbleRef.current &&
          bubbleStCanonRescue &&
          isoRescue &&
          morsyUrgentAppendOnlyTranscriptDomPath({
            planTypeLower: planTypeRef.current.trim(),
            segmentBehaviorMode: segmentBehaviorModeRef.current,
            transcriptSegIsolation: isoRescue,
          }) &&
          !bubbleStCanonRescue.isClosed;

        if (rescueCanonVisibleDom) {
          bubbleStCanonRescue.lockedCommittedFinalOriginal += flushText;
          if (committedOrigDomIntegrityTraceEnabled()) {
            emitCommittedOrigDomOrchestration({
              phase: "flush_iteration_begin",
              source: "flushFinalTextRenderQueue/canon_rescue_paint",
              segmentId: bubbleStCanonRescue.segmentId,
              lockedCanonUtf16Len: bubbleStCanonRescue.lockedCommittedFinalOriginal.length,
              visibleBoundaryUtf16: bubbleStCanonRescue.visibleCommittedBoundary,
              detail: { appendedUtf16Len: flushText.length, kind: "rescue_canon_append" },
            });
          }
          paintMorsyUrgentCanonAppendCommittedOriginalsVisibleDom(
            target,
            bubbleStCanonRescue,
            Date.now(),
            canonImmediateCommittedAppend(planTypeRef.current),
          );
        } else {
          const prevDom = target.textContent ?? "";
          target.textContent = (target.textContent ?? "") + flushText;
          const nextDom = target.textContent ?? "";

          if (
            morsyEffectiveStrictOriginalFinalSeparation(
              planTypeRef.current.trim(),
              segmentBehaviorModeRef.current,
              experimentMorsyUrgentIntercallRef.current,
            )
          ) {
            if (gateSt) gateSt.lockedCommittedFinalOriginal += flushText;
            else if (target === activeBubbleRef.current && activeBubbleStateRef.current) {
              activeBubbleStateRef.current.lockedCommittedFinalOriginal += flushText;
            }
          }

          if (committedOrigDomIntegrityTraceEnabled()) {
            let lockedCanonSnapshot = "";
            if (gateSt) lockedCanonSnapshot = gateSt.lockedCommittedFinalOriginal;
            else if (target === activeBubbleRef.current && activeBubbleStateRef.current) {
              lockedCanonSnapshot = activeBubbleStateRef.current.lockedCommittedFinalOriginal;
            }
            emitCommittedOrigDomMutation({
              source: "flushFinalTextRenderQueue/legacy_concat_textContent",
              integrityMode: "legacy_flush_concat",
              span: target,
              prevText: prevDom,
              nextText: nextDom,
              lockedCanonFull: lockedCanonSnapshot || nextDom,
              visibleBoundaryUtf16: activeBubbleStateRef.current?.visibleCommittedBoundary ?? null,
            });
          }
        }
      }
    }
    scrollPanelFnRef.current?.(false, "queued_final_chars", preGlue);
  }, []);

  const scheduleFinalTextRenderFlush = useCallback(() => {
    if (
      morsyUrgentAppendOnlyTranscriptDomPath({
        planTypeLower: planTypeRef.current.trim(),
        segmentBehaviorMode: segmentBehaviorModeRef.current,
        transcriptSegIsolation:
          segmentBoundaryGuardsRef.current || morsyUrgentTranscriptSegmentGuardsRef.current,
      }) &&
      morsyEffectiveStrictOriginalFinalSeparation(
        planTypeRef.current.trim(),
        segmentBehaviorModeRef.current,
        experimentMorsyUrgentIntercallRef.current,
      )
    ) {
      return;
    }
    if (finalRenderTimerRef.current !== null) return;
    const ms = morsyIsolatedEnglishTranscriptOrchestrationEnabled({
      planTypeLower: planTypeRef.current,
      segmentBehaviorMode: segmentBehaviorModeRef.current,
    })
      ? morsyIsolatedFinalRenderBufferMs(FINAL_TEXT_RENDER_BUFFER_MS)
      : FINAL_TEXT_RENDER_BUFFER_MS;
    finalRenderTimerRef.current = setTimeout(() => {
      finalRenderTimerRef.current = null;
      flushFinalTextRenderQueue();
    }, ms);
  }, [flushFinalTextRenderQueue]);

  const getBufferedFinalTextForActiveBubble = useCallback((): string => {
    const active = activeBubbleRef.current;
    if (!active) return "";
    const activeSegId = activeBubbleStateRef.current?.segmentId;
    const transcriptSegIsolation =
      segmentBoundaryGuardsRef.current || morsyUrgentTranscriptSegmentGuardsRef.current;
    let pending = "";
    for (const item of finalRenderQueueRef.current) {
      if (
        transcriptSegIsolation &&
        activeSegId &&
        item.segmentId &&
        item.segmentId !== activeSegId
      ) {
        continue;
      }
      if (item.target === active) pending += item.text;
    }
    return pending;
  }, []);

  // ── Snapshot accumulators for admin "View Session" ────────────────────────
  // Finalized transcript/translation lines are appended here on each segment.
  // getSnapshot() returns parallel arrays + joined strings (admin aligns rows without splitting on embedded newlines). Cleared when recording stops.
  const transcriptBufRef  = useRef<string[]>([]);
  const translationBufRef = useRef<string[]>([]);
  /** Maps segmentId → row index in transcriptBuf/translationBuf so Soniox endpoint finals and softFinalize share one admin row per segment. */
  const adminSegmentRowIndexRef = useRef<Map<string, number>>(new Map());
  // ── Session safety timers ──────────────────────────────────────────────────
  // inactivityTimerRef: fires stop() after 5 min of no speech tokens.
  // maxSessionTimerRef: fires stop() after 3 hours unconditionally.
  // resetInactivityRef: shared function set by start(), called by buildWs onmessage.
  // heartbeatIntervalRef: pings /session/heartbeat so the server can enforce daily caps and
  // avoid treating the session as stale after navigation (see STALE_SESSION_MS on API).
  const inactivityTimerRef   = useRef<ReturnType<typeof setTimeout> | null>(null);
  const maxSessionTimerRef   = useRef<ReturnType<typeof setTimeout> | null>(null);
  const resetInactivityRef   = useRef<(() => void) | null>(null);
  const heartbeatIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const audioInputLabelRef = useRef("Microphone");
  /** Prevents double stop() when both worklet and heartbeat see the daily cap. */
  const dailyLimitAutoStopRef = useRef(false);
  /** Set from `stop` once defined — used from `dispatchTranslation` for translate 403 daily cap. */
  const dailyLimitShutdownRef = useRef<(msg: string) => void>(() => { /* assigned in useEffect */ });

  const INACTIVITY_TIMEOUT_MS = 5 * 60 * 1000;   // 5 minutes
  const MAX_SESSION_MS        = 3 * 60 * 60 * 1000; // 3 hours

  const startSessionMut = useStartSession();
  const getTokenMut     = useGetTranscriptionToken();

  const translationConfigReporterRef = useRef<(msg: string) => void>(() => {});
  translationConfigReporterRef.current = (msg: string) => {
    setTranslationServiceError((prev) => prev ?? msg);
  };

  /**
   * Tail-follow (Chat-style): snap to `scrollHeight` only if the user was already following the live tail *before*
   * new transcript/translation DOM grew (`followPreGrowth === true`). `followPreGrowth === false` or omitted skips
   * snap (user scrolled away, or no pre-growth latch — do not drag them down).
   */
  const runScrollPanelCore = useCallback(
    (
      force: boolean,
      source: Exclude<TranscriptScrollPanelSource, "force">,
      followPreGrowth?: boolean,
    ) => {
      const diag = transcriptScrollDiagEnabled();
      const verify = transcriptScrollVerifyEnabled();
      const el = containerRef.current?.parentElement;
      if (!el) return;

      const vuLayout =
        committedOrigDomIntegrityTraceEnabled() &&
        isBasicMorsyUrgentPlan(planTypeRef.current.trim());

      transcriptScrollVerifyLogViewport(el, `streaming_append(scrollPanel:${force ? "force" : "follow_rAF"}:${source}:pre=${String(followPreGrowth)})`);

      const t = performance.now();
      const slackDiag = TRANSCRIPT_SCROLL_BOTTOM_SLACK_PX;
      let dGeom = transcriptScrollDistanceFromBottom(el);
      const epsilonNearBottom = dGeom <= TRANSCRIPT_TAIL_STICK_EPS_PX;
      let dBefore: number | undefined;
      if (diag || verify) {
        dBefore = dGeom;
      }

      let stickyIntentPinnedGeom = epsilonNearBottom;
      let snappedProgrammaticTail = false;
      const vuBefore = vuLayout ? transcriptScrollVerifyReadViewport(el) : null;

      const vuEmitOutcome = (
        outcome: "force_snap" | "skip_unpinned" | "snap_tail_follow",
      ) => {
        if (!vuLayout || vuBefore === null) return;
        const vafter = transcriptScrollVerifyReadViewport(el);
        emitMorsyUrgentViewportLayoutTrace({
          phase: "scroll_panel_run_core",
          outcome,
          perfMs: performance.now(),
          source,
          stickyLatch: followPreGrowth,
          snappedProgrammaticTail,
          pinnedGeomEpsilonBefore: epsilonNearBottom,
          pinnedGeomStickyIntentDiag: stickyIntentPinnedGeom,
          distanceFromBottomBefore: vuBefore.distanceFromBottom,
          distanceFromBottomAfter: vafter.distanceFromBottom,
          scrollTopBefore: vuBefore.scrollTop,
          scrollTopAfter: vafter.scrollTop,
          scrollTopDelta: vafter.scrollTop - vuBefore.scrollTop,
          scrollHeightBefore: vuBefore.scrollHeight,
          scrollHeightAfter: vafter.scrollHeight,
          scrollHeightDelta: vafter.scrollHeight - vuBefore.scrollHeight,
          clientHeightBefore: vuBefore.clientHeight,
          clientHeightAfter: vafter.clientHeight,
          clientHeightDelta: vafter.clientHeight - vuBefore.clientHeight,
          overflowAnchorBefore: vuBefore.overflowAnchor,
          overflowAnchorAfter: vafter.overflowAnchor,
        });
      };

      if (force) {
        assignTranscriptScrollerScrollTop(el, el.scrollHeight, `scroll_panel:force_scrollTop(${source})`);
        snappedProgrammaticTail = true;
        syncTailFollowUiFromScroller(el);
        if (diag) {
          transcriptScrollDiagCountApply("force");
          const pinnedAfter = transcriptScrollDistanceFromBottom(el) <= slackDiag;
          transcriptScrollDiagPush({
            t,
            kind: "scroll_panel_apply",
            d: dBefore,
            pinnedBefore: epsilonNearBottom,
            pinnedAfter,
            src: "force",
          });
        }
        vuEmitOutcome("force_snap");
        return;
      }

      let shouldSnapTail: boolean;
      if (followPreGrowth === false) shouldSnapTail = false;
      else if (followPreGrowth === true) shouldSnapTail = true;
      /** No pre-growth latch: do not infer from post-layout epsilon (stale after DOM growth). */
      else shouldSnapTail = false;

      const diagStickyIntent =
        followPreGrowth === true ? true : followPreGrowth === false ? false : epsilonNearBottom;
      stickyIntentPinnedGeom = diagStickyIntent;

      if (!shouldSnapTail) {
        if (diag) {
          transcriptScrollDiagCounts.scrollPanelsSkippedPinnedFalse++;
          transcriptScrollDiagPush({
            t,
            kind: "scroll_panel_skip_pinned_false",
            d: dBefore,
            pinnedBefore: diagStickyIntent,
            pinnedAfter: diagStickyIntent,
            src: source,
          });
        }
        syncTailFollowUiFromScroller(el);
        vuEmitOutcome("skip_unpinned");
        return;
      }

      assignTranscriptScrollerScrollTop(el, el.scrollHeight, `scroll_panel:tail_follow_scrollTop(${source})`);
      snappedProgrammaticTail = true;
      syncTailFollowUiFromScroller(el);
      if (diag) {
        dGeom = transcriptScrollDistanceFromBottom(el);
        transcriptScrollDiagCountApply(source);
        transcriptScrollDiagPush({
          t,
          kind: "scroll_panel_apply",
          d: dBefore,
          pinnedBefore: diagStickyIntent,
          pinnedAfter: dGeom <= slackDiag,
          src: source,
        });
      }
      vuEmitOutcome("snap_tail_follow");
    },
    [syncTailFollowUiFromScroller],
  );

  const scrollPanel = useCallback(
    (
      force = false,
      source: Exclude<TranscriptScrollPanelSource, "force"> = "bubble",
      followPreGrowth?: boolean,
    ) => {
      if (!force && shouldPauseWorkspaceDomPaint()) return;
      const diag = transcriptScrollDiagEnabled();
      const morsyUrgentVp = isBasicMorsyUrgentPlan(planTypeRef.current.trim());
      if (force) {
        if (scrollFollowRafRef.current !== 0) {
          cancelAnimationFrame(scrollFollowRafRef.current);
          scrollFollowRafRef.current = 0;
        }
        scrollFollowDeferredStickyRef.current = undefined;
        if (morsyUrgentVp) {
          morsyUrgentStickyTrueTailScrollDedupeFingerprintRef.current = "";
        }
        if (diag) {
          transcriptScrollDiagCounts.scrollPanelsTotal++;
          transcriptScrollDiagMaybePeriodicSummary();
        }
        runScrollPanelCore(true, source);
        if (committedOrigDomIntegrityTraceEnabled()) {
          emitCommittedOrigDomOrchestration({
            phase: "raf_tail_follow_scheduled",
            source: `scrollPanel/force_sync:${source}`,
            detail: { force: true },
          });
          emitCommittedOrigDomPassiveSample({
            sourceTag: "scroll_panel_after_force_core",
            committedSpan: activeBubbleRef.current,
            lockedCanonFull: activeBubbleStateRef.current?.lockedCommittedFinalOriginal ?? "",
            visibleBoundaryUtf16: activeBubbleStateRef.current?.visibleCommittedBoundary ?? null,
          });
        }
        return;
      }

      scrollFollowDeferredSrcRef.current = source;
      scrollFollowDeferredStickyRef.current = mergeDeferTailSticky(
        scrollFollowDeferredStickyRef.current,
        followPreGrowth,
      );

      const mergedSticky = scrollFollowDeferredStickyRef.current;

      /** Sticky-before-growth is explicit **false**: never RAF tail-follow (post-layout epsilon is stale after growth anyway). */
      if (mergedSticky === false) {
        if (scrollFollowRafRef.current !== 0) {
          cancelAnimationFrame(scrollFollowRafRef.current);
          scrollFollowRafRef.current = 0;
        }
        if (committedOrigDomIntegrityTraceEnabled()) {
          emitCommittedOrigDomOrchestration({
            phase: "tail_follow_suppressed_explicit_unpinned",
            source: `scrollPanel:${source}`,
            detail: {
              followPreGrowthCallsite: followPreGrowth,
              coalescedSticky: mergedSticky,
            },
          });
        }
        scrollFollowDeferredStickyRef.current = undefined;
        return;
      }

      if (scrollFollowRafRef.current !== 0) return;

      const scrollParent = containerRef.current?.parentElement ?? null;
      if (morsyUrgentVp && mergedSticky === true && scrollParent) {
        const fp = canonWsIsolationRecordingRef.current && source === "canon_ws"
          ? peekCanonWsStickyTailScrollSnapshot({
              scrollParent,
              transcriptRoot: containerRef.current,
            })
          : peekMorsyUrgentStickyTailScrollSnapshot({
              scrollParent,
              bubbleState: activeBubbleStateRef.current,
              committedSpan: activeBubbleRef.current,
              nfSpan: activeBubbleNFRef.current,
            });
        if (fp === morsyUrgentStickyTrueTailScrollDedupeFingerprintRef.current) {
          if (committedOrigDomIntegrityTraceEnabled()) {
            emitCommittedOrigDomOrchestration({
              phase: "tail_follow_suppressed_sticky_true_fingerprint_stable",
              source: `scrollPanel:${source}`,
              detail: { fingerprint: fp.length > 196 ? `${fp.slice(0, 196)}\u2026` : fp },
            });
          }
          scrollFollowDeferredStickyRef.current = undefined;
          return;
        }
      }

      if (diag) {
        transcriptScrollDiagCounts.scrollPanelsTotal++;
        transcriptScrollDiagMaybePeriodicSummary();
      }

      if (committedOrigDomIntegrityTraceEnabled()) {
        emitCommittedOrigDomOrchestration({
          phase: "raf_tail_follow_scheduled",
          source: `scrollPanel/requestAnimationFrame:${source}`,
          detail: {
            coalescingSticky: scrollFollowDeferredStickyRef.current,
          },
        });
      }

      scrollFollowRafRef.current = requestAnimationFrame(() => {
        scrollFollowRafRef.current = 0;
        const mergedPre = scrollFollowDeferredStickyRef.current;
        scrollFollowDeferredStickyRef.current = undefined;
        runScrollPanelCore(false, scrollFollowDeferredSrcRef.current, mergedPre);
        if (
          isBasicMorsyUrgentPlan(planTypeRef.current.trim()) &&
          mergedPre === true &&
          containerRef.current?.parentElement
        ) {
          const elNow = containerRef.current.parentElement!;
          morsyUrgentStickyTrueTailScrollDedupeFingerprintRef.current =
            canonWsIsolationRecordingRef.current && source === "canon_ws"
              ? peekCanonWsStickyTailScrollSnapshot({
                  scrollParent: elNow,
                  transcriptRoot: containerRef.current,
                })
              : peekMorsyUrgentStickyTailScrollSnapshot({
                  scrollParent: elNow,
                  bubbleState: activeBubbleStateRef.current,
                  committedSpan: activeBubbleRef.current,
                  nfSpan: activeBubbleNFRef.current,
                });
        }
        if (committedOrigDomIntegrityTraceEnabled()) {
          emitCommittedOrigDomPassiveSample({
            sourceTag: "scroll_panel_after_tail_follow_rAF",
            committedSpan: activeBubbleRef.current,
            lockedCanonFull: activeBubbleStateRef.current?.lockedCommittedFinalOriginal ?? "",
            visibleBoundaryUtf16: activeBubbleStateRef.current?.visibleCommittedBoundary ?? null,
          });
        }
      });
    },
    [runScrollPanelCore],
  );
  scrollPanelFnRef.current = scrollPanel;

  const jumpTailFollow = useCallback(() => {
    scrollPanel(true);
  }, [scrollPanel]);

  /** Renderer-integrity trace: emits only for `morsy-urgent` plan + `morsy-intercall-isolated-experiment` segment mode (see instrumentation module). */
  useEffect(() => {
    registerCommittedOrigDomIntegrityTraceStrictScopeGate(() => {
      if (!isBasicMorsyUrgentPlan(planTypeRef.current)) return false;
      return morsyIntercallIsolatedSandboxSegment(segmentBehaviorModeRef.current);
    });
    return () => registerCommittedOrigDomIntegrityTraceStrictScopeGate(() => false);
  }, []);

  useEffect(() => {
    registerTrialHetznerStreamTracePlanGate(() =>
      planUsesHetznerCanonStreamingStt(planTypeRef.current),
    );
    return () => registerTrialHetznerStreamTracePlanGate(() => false);
  }, []);

  useEffect(() => {
    registerTrialHetznerSpeakerTracePlanGate(() =>
      planUsesHetznerCanonStreamingStt(planTypeRef.current),
    );
    return () => registerTrialHetznerSpeakerTracePlanGate(() => false);
  }, []);

  useEffect(() => {
    registerTrialHetznerProvisionalRowPlanGate(() =>
      planUsesHetznerCanonStreamingStt(planTypeRef.current),
    );
    return () => registerTrialHetznerProvisionalRowPlanGate(() => false);
  }, []);

  useEffect(() => {
    registerTrialHetznerDomAuditPlanGate(() =>
      planUsesHetznerCanonStreamingStt(planTypeRef.current),
    );
    return () => registerTrialHetznerDomAuditPlanGate(() => false);
  }, []);

  useEffect(() => {
    registerTrialHetznerMergedOriginalPlanGate(() =>
      planUsesHetznerCanonStreamingStt(planTypeRef.current),
    );
    return () => registerTrialHetznerMergedOriginalPlanGate(() => false);
  }, []);

  useEffect(() => {
    transcriptScrollDiagInstallGlobalDumpHook();
  }, []);

  /** Avoid rAF snapping after transcript mount teardown (recording stop / workspace unmount). */
  useEffect(() => {
    return () => {
      if (scrollFollowRafRef.current !== 0) {
        cancelAnimationFrame(scrollFollowRafRef.current);
        scrollFollowRafRef.current = 0;
      }
    };
  }, []);

  useEffect(() => {
    if (!transcriptScrollVerifyEnabled()) return;
    const w = window as unknown as {
      __interpreterAiTranscriptJumpTail?: () => void;
      __interpreterAiTranscriptSnapViewport?: (tag?: string) => void;
      __interpreterAiTranscriptFollowPinnedSnapshot?: () => boolean;
    };
    w.__interpreterAiTranscriptJumpTail = () => jumpTailFollow();
    w.__interpreterAiTranscriptSnapViewport = (tag = "manual_console") =>
      transcriptScrollVerifyLogViewport(containerRef.current?.parentElement ?? undefined, tag);
    w.__interpreterAiTranscriptFollowPinnedSnapshot = () => {
      const el = containerRef.current?.parentElement;
      if (!el) return true;
      return transcriptScrollDistanceFromBottom(el) <= TRANSCRIPT_TAIL_STICK_EPS_PX;
    };
    return () => {
      delete w.__interpreterAiTranscriptJumpTail;
      delete w.__interpreterAiTranscriptSnapViewport;
      delete w.__interpreterAiTranscriptFollowPinnedSnapshot;
    };
  }, [jumpTailFollow]);

  useEffect(() => {
    if (!transcriptScrollVerifyEnabled() && !committedOrigDomIntegrityTraceEnabled()) return;
    let cancelled = false;
    let rafGeo = 0;
    let bootAttempts = 0;
    const mo = new MutationObserver(() => {
      cancelAnimationFrame(rafGeo);
      rafGeo = requestAnimationFrame(() => {
        if (cancelled) return;
        const scrollEl = containerRef.current?.parentElement;
        transcriptScrollVerifyLogViewport(scrollEl, "mutation_observer_post_layout(children_changed)");
        if (committedOrigDomIntegrityTraceEnabled()) {
          emitCommittedOrigDomOrchestration({
            phase: "mutation_observer_raffed_sample",
            source: "transcript_scroll_mo_children_rAF",
          });
          emitCommittedOrigDomPassiveSample({
            sourceTag: "mutation_observer_post_layout_rAF",
            committedSpan: activeBubbleRef.current,
            lockedCanonFull: activeBubbleStateRef.current?.lockedCommittedFinalOriginal ?? "",
            visibleBoundaryUtf16: activeBubbleStateRef.current?.visibleCommittedBoundary ?? null,
          });
          if (
            scrollEl &&
            isBasicMorsyUrgentPlan(planTypeRef.current.trim())
          ) {
            const v = transcriptScrollVerifyReadViewport(scrollEl);
            emitMorsyUrgentViewportLayoutTrace({
              phase: "mutation_observer_raffed_geometry",
              source: "transcript_scroll_mo_children_rAF",
              perfMs: performance.now(),
              ...v,
              distanceFromTailPx: transcriptScrollDistanceFromBottom(scrollEl),
              committedDomUtf16Len: activeBubbleRef.current?.textContent?.length ?? 0,
              nfDomUtf16Len: activeBubbleNFRef.current?.textContent?.length ?? 0,
            });
          }
        }
      });
    });

    let roOuter: ResizeObserver | null = null;
    let roInner: ResizeObserver | null = null;
    const triedBoot = (): void => {
      if (cancelled || bootAttempts > 480) return;
      bootAttempts++;
      const inner = containerRef.current;
      const scrollEl = inner?.parentElement;
      if (!inner || !scrollEl) {
        requestAnimationFrame(triedBoot);
        return;
      }
      mo.observe(inner, { subtree: true, childList: true, characterData: true });
      transcriptScrollVerifyLogViewport(scrollEl, "verify_observers_online");

      const bumpRo = (): void => {
        cancelAnimationFrame(rafGeo);
        rafGeo = requestAnimationFrame(() => {
          if (cancelled) return;
          transcriptScrollVerifyLogViewport(containerRef.current?.parentElement ?? undefined, "resize_observer(scroll_or_content_box)");
          const scrollRo = containerRef.current?.parentElement;
          if (committedOrigDomIntegrityTraceEnabled()) {
            emitCommittedOrigDomOrchestration({
              phase: "resize_observer_raffed_sample",
              source: "transcript_scroll_resize_rAF",
            });
            emitCommittedOrigDomPassiveSample({
              sourceTag: "resize_observer_post_layout_rAF",
              committedSpan: activeBubbleRef.current,
              lockedCanonFull: activeBubbleStateRef.current?.lockedCommittedFinalOriginal ?? "",
              visibleBoundaryUtf16: activeBubbleStateRef.current?.visibleCommittedBoundary ?? null,
            });
            if (scrollRo && isBasicMorsyUrgentPlan(planTypeRef.current.trim())) {
              const v = transcriptScrollVerifyReadViewport(scrollRo);
              emitMorsyUrgentViewportLayoutTrace({
                phase: "resize_observer_raffed_geometry",
                source: "transcript_scroll_resize_rAF",
                perfMs: performance.now(),
                ...v,
                distanceFromTailPx: transcriptScrollDistanceFromBottom(scrollRo),
                committedDomUtf16Len: activeBubbleRef.current?.textContent?.length ?? 0,
                nfDomUtf16Len: activeBubbleNFRef.current?.textContent?.length ?? 0,
              });
            }
          }
        });
      };
      roOuter = new ResizeObserver(bumpRo);
      roInner = new ResizeObserver(bumpRo);
      try {
        roOuter.observe(scrollEl);
        roInner.observe(inner);
      } catch {
        /* ignore ResizeObserver quirks in older browsers */
      }
    };
    triedBoot();

    return () => {
      cancelled = true;
      mo.disconnect();
      roOuter?.disconnect();
      roInner?.disconnect();
      cancelAnimationFrame(rafGeo);
    };
  }, []);

  useLayoutEffect(() => {
    let cancelled = false;
    let attachedEl: HTMLElement | null = null;
    let onScroll: (() => void) | undefined;
    let raf2 = 0;

    const tryAttach = (): boolean => {
      const inner = containerRef.current;
      const scrollParent = inner?.parentElement ?? null;
      if (!scrollParent || cancelled) return false;
      attachedEl = scrollParent as HTMLElement;

      onScroll = () => {
        const el = attachedEl!;
        transcriptScrollVerifyLogViewport(el, "scroll_listener");
        const dNow = transcriptScrollDistanceFromBottom(el);
        syncTailFollowUiFromScroller(el);
        if (transcriptScrollDiagEnabled()) {
          const pinnedNowGeom = dNow <= TRANSCRIPT_TAIL_STICK_EPS_PX;
          transcriptScrollDiagCounts.scrollEvents++;
          transcriptScrollDiagPush({
            t: performance.now(),
            kind: "scroll_listener",
            d: dNow,
            pinnedBefore: pinnedNowGeom,
            pinnedAfter: pinnedNowGeom,
          });
          transcriptScrollDiagMaybePeriodicSummary();
        }
      };

      attachedEl.addEventListener("scroll", onScroll, { passive: true });
      if (transcriptScrollDiagEnabled()) {
        transcriptScrollDiagAttachOk = true;
      }
      onScroll();
      return true;
    };

    const raf1 = requestAnimationFrame(() => {
      if (cancelled) return;
      if (!tryAttach()) {
        raf2 = requestAnimationFrame(() => {
          if (!cancelled) {
            tryAttach();
            if (transcriptScrollDiagEnabled() && !transcriptScrollDiagAttachOk) {
              console.warn(
                "[transcript_scroll_diag] scroll listener failed to attach after 2 animation frames — transcript scroller gestures not observed.",
              );
            }
          }
        });
      }
    });

    return () => {
      cancelled = true;
      cancelAnimationFrame(raf1);
      if (raf2) cancelAnimationFrame(raf2);
      if (attachedEl && onScroll) attachedEl.removeEventListener("scroll", onScroll);
      if (transcriptScrollDiagEnabled()) {
        transcriptScrollDiagAttachOk = false;
      }
    };
  }, [syncTailFollowUiFromScroller]);

  // ── THE FINAL BOSS (canonical) · dispatchTranslation ─────────────────────────
  // Live: debounced previews + per-bubble abort. Every finalized segment sends the FULL source sentence
  // to translate (no tail-only payloads, no streamingDelta merge) — one replace of the translation cell,
  // then optional lock — avoids mixed-language locked rows from incremental MT tails.
  const dispatchTranslation = useCallback((
    text: string,
    lang: string,
    isFinal = false,
    options?: {
      lockOnFinal?: boolean;
      skipOpenAiLiveDebounce?: boolean;
      suppressEarlyHardFinal?: boolean;
      /** Row index in transcriptBuf/translationBuf for this finalized segment (admin snapshot); avoids writing into the wrong line when the next segment finalizes before this translate returns. */
      adminSnapshotLineIndex?: number;
    },
    segmentIdLock?: string,
  ) => {
    const state = activeBubbleStateRef.current;
    if (!state || text.trim().length < 3) return;

    if (canonWsIsolationGateNow()) return;

    const requestSegmentId = segmentIdLock ?? state.segmentId;
    if (requestSegmentId !== state.segmentId) return;

    if (!translationEnabledRef.current) return;

    if (isProvisionalSpeakerRowPending(pendingSpeakerSwitchRef.current, state.segmentId)) return;

    if (state.translationLocked) return;
    if (segmentBoundaryGuardsRef.current && !isFinal && (state.finalizing || state.isClosed)) return;
    const lockOnFinal = options?.lockOnFinal ?? true;
    if (isFinal && lockOnFinal && !options?.suppressEarlyHardFinal) {
      state.hardFinalRequested = true;
    }
    const words = countWords(text);
    const chars = text.length;

    const pair = langPairRef.current;
    const sonioxHint = lang;
    const rawCandidate =
      state.segmentSourceLang !== null
        ? state.segmentSourceLang
        : validateLangByScript(sonioxHint, text, pair);
    const vRaw = validateLangByScript(rawCandidate, text, pair);
    const vSon = validateLangByScript(sonioxHint, text, pair);
    const majorityHint = majoritySourceFromFirstWords(text, sonioxHint, pair);
    const validatedSonioxForUnique = validateLangByScript(sonioxHint, text, pair);
    const uniqueFromValidatedSoniox = uniquePairMemberForLang(validatedSonioxForUnique, pair);
    const uniqueFromRawSoniox = uniquePairMemberForLang(sonioxHint, pair);
    const dominantForSource = detectDominantScript(text);
    const scriptUniqueSource =
      dominantForSource
        ? (() => {
            const aFits = scriptSupportsLang(dominantForSource.langs, pair.a);
            const bFits = scriptSupportsLang(dominantForSource.langs, pair.b);
            if (aFits && !bFits) return pair.a;
            if (bFits && !aFits) return pair.b;
            return null;
          })()
        : null;
    const chosenSource =
      majorityHint ??
      uniqueFromValidatedSoniox ??
      uniqueFromRawSoniox ??
      scriptUniqueSource ??
      stableSonioxBilingualOrder(pair).a;
    let dispatchLang = state.segmentSourceLang ?? chosenSource;

    const segmentSourceLangBeforePersist = state.segmentSourceLang;
    const evidenceTextForPersist = collapseWs(liveBufferRef.current);
    const evidenceWordsAtPersist = countWords(evidenceTextForPersist);
    const evidenceCharsAtPersist = evidenceTextForPersist.length;
    const persistGatePassed =
      !state.translationLocked &&
      state.segmentSourceLang === null &&
      evidenceWordsAtPersist >= DIRECTION_LOCK_MIN_WORDS &&
      evidenceCharsAtPersist >= DIRECTION_LOCK_MIN_CHARS;
    const snappedPersistApplied = false;
    const snappedPersistValue: string | null = null;

    const targetOppositeBeforeHardGuard = targetOppositeInPair(dispatchLang, pair);
    let myTargetLang = targetOppositeBeforeHardGuard;
    if (!state.translationLocked) {
      state.segmentTargetLang = myTargetLang;
    }

    const hardGuardTriggered = matchesLang(dispatchLang, myTargetLang);
    if (hardGuardTriggered) {
      // Hard guard: translation target must always be the opposite side.
      myTargetLang = matchesLang(dispatchLang, pair.a) ? pair.b : pair.a;
      if (!state.translationLocked) {
        state.segmentTargetLang = myTargetLang;
      }
    }

    const directionCorrelationId = liveDirectionTraceEnabled()
      ? `dir-${requestSegmentId}-${liveDirectionTraceNextSeq()}`
      : "";

    const emitDirectionResolve = (phase: "openai_debounce_schedule" | "api_bound") => {
      if (!directionCorrelationId) return;
      liveDirectionTraceDispatchResolve({
        seq: liveDirectionTraceNextSeq(),
        phase,
        correlationId: directionCorrelationId,
        segmentId: requestSegmentId,
        pairA: pair.a,
        pairB: pair.b,
        langParam: sonioxHint,
        detectedLangRef: detectedLangRef.current,
        rawCandidate,
        vRaw,
        vSon,
        majorityHint,
        uniqueFromValidatedSoniox,
        uniqueFromRawSoniox,
        chosenSource,
        segmentSourceLangBeforePersist,
        persistGatePassed,
        evidenceWordsAtPersist,
        evidenceCharsAtPersist,
        snappedPersistApplied,
        snappedPersistValue,
        dispatchLang,
        targetOppositeBeforeHardGuard,
        hardGuardTriggered,
        myTargetLang,
        dispatchWords: words,
        dispatchChars: chars,
        liveBufferLen: liveBufferRef.current.length,
        translationLocked: state.translationLocked,
        segmentSourceLangAfter: state.segmentSourceLang,
        segmentTargetLangAfter: state.segmentTargetLang,
        isFinal,
        skipOpenAiLiveDebounce: options?.skipOpenAiLiveDebounce,
      });
    };

    const baseDirectionHypothesisTags = buildDirectionHypothesisTags({
      hardGuardTriggered,
      snappedPersistApplied,
      persistGatePassed,
      majorityHint,
      segmentSourceLangBeforePersist,
      langParam: sonioxHint,
      dispatchLang,
      fetchAborted: false,
    });

    const dirFailureTags = (abortedInFlight: boolean) =>
      abortedInFlight && !baseDirectionHypothesisTags.includes("race")
        ? [...baseDirectionHypothesisTags, "race" as const]
        : baseDirectionHypothesisTags;

    const { transTextEl } = state;

    const reason: TranslationTriggerReason = isFinal ? "segment_finalize" : "early_hint";
    const estimatedTokens = Math.max(1, Math.round(chars * EST_TOKENS_PER_CHAR));
    const nowMs = Date.now();
    const diag = translationDiagRef.current;
    diag.callCount += 1;
    diag.estimatedTokensTotal += estimatedTokens;
    diag.callTimestampsMs.push(nowMs);
    diag.perSegmentCalls.set(
      state.segmentId,
      (diag.perSegmentCalls.get(state.segmentId) ?? 0) + 1,
    );
    if (diag.lastInputMeta?.segmentId === state.segmentId) {
      const cDiff = Math.abs(diag.lastInputMeta.chars - chars);
      const wDiff = Math.abs(diag.lastInputMeta.words - words);
      if (cDiff <= 8 && wDiff <= 2) {
        diag.redundantCalls += 1;
        console.info(
          "[translation_redundant]",
          `time=${new Date(nowMs).toISOString()}`,
          `segment_id=${state.segmentId}`,
          `chars_prev=${diag.lastInputMeta.chars}`,
          `chars_now=${chars}`,
          `words_prev=${diag.lastInputMeta.words}`,
          `words_now=${words}`,
        );
      }
    }
    diag.lastInputMeta = { segmentId: state.segmentId, chars, words };
    console.info(
      "[translation_call]",
      `time=${new Date(nowMs).toISOString()}`,
      `segment_id=${state.segmentId}`,
      `reason=${reason}`,
      `is_final=${isFinal ? "true" : "false"}`,
      `buffer_words=${words}`,
      `buffer_chars=${chars}`,
      `estimated_tokens=${estimatedTokens}`,
    );

    if (
      !isFinal &&
      !options?.skipOpenAiLiveDebounce
    ) {
      recordTranslationLiveDebounceSchedule(text);
      openaiLiveDebouncePayloadRef.current = { text, lang, segmentId: requestSegmentId };
      if (openaiLiveDebounceTimerRef.current !== null) {
        clearTimeout(openaiLiveDebounceTimerRef.current);
      }
      openaiLiveDebounceTimerRef.current = setTimeout(() => {
        openaiLiveDebounceTimerRef.current = null;
        const p = openaiLiveDebouncePayloadRef.current;
        openaiLiveDebouncePayloadRef.current = null;
        if (!p) return;
        if (!isRecRef.current) return;
        const stNow = activeBubbleStateRef.current;
        if (!stNow || stNow.segmentId !== p.segmentId) return;
        if (stNow.translationLocked || stNow.finalizing) return;
        if (segmentBoundaryGuardsRef.current && stNow.isClosed) return;
        const freshText = liveBufferRef.current.trim();
        if (freshText.length < 3) return;
        const langNow = stNow.segmentSourceLang ?? detectedLangRef.current;
        dispatchTranslationRef.current(
          freshText,
          langNow,
          false,
          { skipOpenAiLiveDebounce: true },
          p.segmentId,
        );
      }, experimentMorsyUrgentIntercallRef.current ? INTERCALL_OPENAI_LIVE_DEBOUNCE_MS : OPENAI_LIVE_DEBOUNCE_MS);
      emitDirectionResolve("openai_debounce_schedule");
      return;
    }

    recordTranslationDispatch({
      sourceText: text,
      isFinal,
    });

    // Full source on every final (and on every live dispatch); never tail-only or streamingDelta —
    // avoids Frankenstein merges and mixed-language rows before lock.
    const requestIsFinal = isFinal;
    const apiText = text;
    const useStreamingDelta = false;

    let liveAbortForThisRequest: AbortController | undefined;
    if (isFinal) {
      state.liveTranslationAbort?.abort();
      state.liveTranslationAbort = null;
    } else {
      state.liveTranslationAbort?.abort();
      state.liveTranslationAbort = new AbortController();
      liveAbortForThisRequest = state.liveTranslationAbort;
    }

    state.seq += 1;
    const mySeq = state.seq;

    const traceId = liveBlankTraceEnabled()
      ? `${requestSegmentId}:seq${mySeq}:${Date.now()}`
      : "";
    const liveBufAtDispatchStart = liveBufferRef.current.length;
    const cellBeforeSnapshot = (state.transTextEl.textContent ?? "").trim();
    const cellHadSnapshot = translationCellLooksFilled(state.transTextEl);
    const wsSnapDispatch = liveBlankTraceGetLastWsSnapshot();

    if (traceId) {
      const snApi = maybeSnippet(apiText);
      const snFull = maybeSnippet(text);
      liveBlankTraceDispatchStart({
        traceId,
        segmentId: requestSegmentId,
        mySeq,
        isFinalDispatch: isFinal,
        requestIsFinal,
        useStreamingDelta,
        dispatchWords: words,
        dispatchCharsFullText: text.length,
        dispatchCharsApiPayload: apiText.length,
        dispatchLang,
        myTargetLang,
        segmentSourceLang: state.segmentSourceLang,
        detectedLangRef: detectedLangRef.current,
        translationCellCharsBefore: cellBeforeSnapshot.length,
        translationCellHadNonPlaceholderContent: cellHadSnapshot,
        liveBufferLenAtDispatch: liveBufAtDispatchStart,
        wsSnapshot: wsSnapDispatch,
        ...(snApi !== undefined ? { apiPayloadSnippet: snApi } : {}),
        ...(snFull !== undefined ? { fullSourceSnippet: snFull } : {}),
      });
    }

    emitDirectionResolve("api_bound");

    void (async () => {
      try {
        const recordingSessionId = sessionIdRef.current;
        const basicMorsyOpenAiExperimentOpts =
          experimentMorsyUrgentIntercallRef.current || morsyUrgentAttachOpenAiExperimentRef.current
            ? ({ experimentalBasicMorsyOpenAiOnly: true } as const)
            : {};
        const morsyIntercallEmbeddedEnglishPromptOpts = morsyUrgentEmbeddedEnglishFetchOpts();
        const guardSnap = () => ({
          mySeq,
          lastAppliedSeq: state.lastAppliedSeq,
          lastShownSeq: state.lastShownSeq,
          requestIsFinal,
          isFinalDispatch: isFinal,
          aborted: liveAbortForThisRequest?.signal.aborted ?? false,
          translationLocked: state.translationLocked,
          hardFinalRequested: state.hardFinalRequested,
          finalizing: state.finalizing,
          isClosed: state.isClosed,
        });
        const maxFetchAttempts = requestIsFinal ? 3 : 1;
        let translated = "";
        let translationEngineHint: TranslationEngineHint | undefined;
        const emitSuspectGuardDrop = () => {
          const tr = translated.trim();
          if (!tr || !looksLikeUntranslatedCopy(text, tr)) return;
          emitLiveDirectionSameLanguageFailure({
            correlationId:       directionCorrelationId,
            segmentId:           requestSegmentId,
            isFinalDispatch:     isFinal,
            sourceFullText:      text,
            translatedAfterRetries: tr,
            srcLangSent:         dispatchLang,
            tgtLangSent:         myTargetLang,
            detectedLangRef:     detectedLangRef.current,
            segmentSourceLang:   state.segmentSourceLang,
            dispatchLang,
            chosenSource,
            majorityHint,
            useStreamingDelta,
            requestIsFinal,
            paintOutcome:        "guard_drop",
            hypothesisTags:      dirFailureTags(liveAbortForThisRequest?.signal.aborted ?? false),
          });
        };
        for (let fetchAttempt = 0; fetchAttempt < maxFetchAttempts; fetchAttempt++) {
          if (fetchAttempt > 0) {
            await new Promise<void>(res => setTimeout(res, 400 * fetchAttempt));
          }
          if (requestSegmentId !== state.segmentId) {
            traceDispatchGuard(traceId, "before_fetch_loop", "segment_mismatch", guardSnap());
            return;
          }
          if (!transTextEl.isConnected) {
            traceDispatchGuard(traceId, "before_fetch_loop", "dom_detached", guardSnap());
            return;
          }
          if (state.translationLocked) {
            traceDispatchGuard(traceId, "before_fetch_loop", "translation_locked", guardSnap());
            return;
          }
          if (!requestIsFinal && state.hardFinalRequested) {
            traceDispatchGuard(traceId, "before_fetch_loop", "hard_final_supersedes_live", guardSnap());
            return;
          }
          if (!isFinal && state.finalizing) {
            traceDispatchGuard(traceId, "before_fetch_loop", "finalizing_blocks_live", guardSnap());
            return;
          }
          if (liveAbortForThisRequest?.signal.aborted) {
            traceDispatchGuard(traceId, "before_fetch_loop", "aborted_before_fetch", guardSnap());
            return;
          }
          if (segmentBoundaryGuardsRef.current) {
            if (state.isClosed && !requestIsFinal) {
              traceDispatchGuard(traceId, "before_fetch_loop", "segment_closed_live_blocked", guardSnap());
              return;
            }
            if (!requestIsFinal && mySeq < state.lastAppliedSeq) {
              traceDispatchGuard(traceId, "before_fetch_loop", "stale_seq_live_superseded", guardSnap());
              return;
            }
          }

          const tr = await fetchTranslation(
            apiText,
            dispatchLang,
            myTargetLang,
            (m) => translationConfigReporterRef.current(m),
            {
              streamingDelta:         useStreamingDelta && !requestIsFinal,
              fullSegmentForFallback: useStreamingDelta && !requestIsFinal ? text : undefined,
              isFinal: requestIsFinal,
              signal:   liveAbortForThisRequest?.signal,
              onGlossaryApplied: t => glossaryNotifyRef.current(t),
              ...(directionCorrelationId ? { directionTraceId: directionCorrelationId } : {}),
              ...(segmentBoundaryGuardsRef.current
                ? { segmentId: state.segmentId, clientSeq: mySeq }
                : {}),
              ...(recordingSessionId != null && recordingSessionId > 0 ? { sessionId: recordingSessionId } : {}),
              ...basicMorsyOpenAiExperimentOpts,
              ...morsyIntercallEmbeddedEnglishPromptOpts,
            },
          );
          if (tr.dailyLimitReached) {
            traceDispatchGuard(traceId, "before_fetch_loop", "daily_limit_from_primary_response", guardSnap());
            dailyLimitShutdownRef.current(tr.dailyLimitMessage ?? DAILY_LIMIT_STOP_MESSAGE);
            return;
          }
          translated = tr.text;
          translationEngineHint = tr.translationEngine ?? translationEngineHint;
          if (traceId) {
            liveBlankTraceFetchAttempt({
              traceId,
              fetchAttempt,
              requestIsFinal,
              trimmedLen: tr.text.trim().length,
              brokeRetryLoop: Boolean(tr.text.trim()),
            });
          }
          if (translated?.trim()) break;
        }
        if (!translated?.trim() && isFinal && text.trim().length >= 3) {
          await new Promise<void>(res => setTimeout(res, 450));
          if (requestSegmentId !== state.segmentId) {
            traceDispatchGuard(traceId, "after_fetch_before_paint", "segment_mismatch_before_final_retry", guardSnap());
            return;
          }
          if (!transTextEl.isConnected) {
            traceDispatchGuard(traceId, "after_fetch_before_paint", "dom_detached_before_final_retry", guardSnap());
            return;
          }
          if (state.translationLocked) {
            traceDispatchGuard(traceId, "after_fetch_before_paint", "translation_locked_before_final_retry", guardSnap());
            return;
          }
          const trRetry = await fetchTranslation(
            text,
            dispatchLang,
            myTargetLang,
            (m) => translationConfigReporterRef.current(m),
            {
              streamingDelta: false,
              isFinal: true,
              onGlossaryApplied: t => glossaryNotifyRef.current(t),
              ...(directionCorrelationId ? { directionTraceId: directionCorrelationId } : {}),
              ...(segmentBoundaryGuardsRef.current
                ? { segmentId: state.segmentId, clientSeq: mySeq }
                : {}),
              ...(recordingSessionId != null && recordingSessionId > 0 ? { sessionId: recordingSessionId } : {}),
              ...basicMorsyOpenAiExperimentOpts,
              ...morsyIntercallEmbeddedEnglishPromptOpts,
            },
          );
          if (trRetry.dailyLimitReached) {
            traceDispatchGuard(traceId, "after_fetch_before_paint", "daily_limit_final_retry_response", guardSnap());
            dailyLimitShutdownRef.current(trRetry.dailyLimitMessage ?? DAILY_LIMIT_STOP_MESSAGE);
            return;
          }
          translated = trRetry.text;
          translationEngineHint = trRetry.translationEngine ?? translationEngineHint;
        }
        if (translated?.trim() && looksLikeUntranslatedCopy(text, translated)) {
          if (traceId) {
            liveBlankTraceUntranslatedCopy({ traceId, retriedOpposite: false });
          }
          const trOppRetry = await fetchTranslation(
            text,
            dispatchLang,
            myTargetLang,
            (m) => translationConfigReporterRef.current(m),
            {
              streamingDelta: false,
              isFinal: requestIsFinal,
              signal: liveAbortForThisRequest?.signal,
              onGlossaryApplied: t => glossaryNotifyRef.current(t),
              ...(directionCorrelationId ? { directionTraceId: directionCorrelationId } : {}),
              ...(segmentBoundaryGuardsRef.current
                ? { segmentId: state.segmentId, clientSeq: mySeq }
                : {}),
              ...(recordingSessionId != null && recordingSessionId > 0 ? { sessionId: recordingSessionId } : {}),
              ...basicMorsyOpenAiExperimentOpts,
              ...morsyIntercallEmbeddedEnglishPromptOpts,
            },
          );
          if (trOppRetry.dailyLimitReached) {
            traceDispatchGuard(traceId, "after_fetch_before_paint", "daily_limit_opposite_retry", guardSnap());
            dailyLimitShutdownRef.current(trOppRetry.dailyLimitMessage ?? DAILY_LIMIT_STOP_MESSAGE);
            return;
          }
          if (trOppRetry.text?.trim() && !looksLikeUntranslatedCopy(text, trOppRetry.text)) {
            translated = trOppRetry.text;
            translationEngineHint = trOppRetry.translationEngine ?? translationEngineHint;
            if (traceId) {
              liveBlankTraceUntranslatedCopy({
                traceId,
                retriedOpposite: true,
                retryTrimmedLen: trOppRetry.text.trim().length,
              });
            }
          }
        }
        if (requestSegmentId !== state.segmentId) {
          emitSuspectGuardDrop();
          traceDispatchGuard(traceId, "after_fetch_before_paint", "segment_mismatch_post_processing", guardSnap());
          return;
        }

        if (state.translationLocked) {
          emitSuspectGuardDrop();
          traceDispatchGuard(traceId, "after_fetch_before_paint", "translation_locked_post_processing", guardSnap());
          return;
        }
        if (!requestIsFinal && state.hardFinalRequested) {
          emitSuspectGuardDrop();
          traceDispatchGuard(traceId, "after_fetch_before_paint", "hard_final_race_post_processing", guardSnap());
          return;
        }
        if (!isFinal && state.finalizing) {
          emitSuspectGuardDrop();
          traceDispatchGuard(traceId, "after_fetch_before_paint", "finalizing_race_post_processing", guardSnap());
          return;
        }
        if (segmentBoundaryGuardsRef.current) {
          if (state.isClosed && !requestIsFinal) {
            emitSuspectGuardDrop();
            traceDispatchGuard(traceId, "after_fetch_before_paint", "segment_closed_post_processing", guardSnap());
            return;
          }
          if (mySeq < state.lastAppliedSeq) {
            emitSuspectGuardDrop();
            traceDispatchGuard(traceId, "after_fetch_before_paint", "stale_seq_post_processing", guardSnap());
            return;
          }
        }

        if (!translated?.trim()) {
          recordTranslationUiBlankAfterFetch({
            lane: requestIsFinal ? "final" : "live",
            sourceChars: text.length,
          });
          if (traceId) {
            liveBlankTracePaintSuppressed({
              traceId,
              code: "blank_after_fetch_no_paint",
              requestIsFinal,
              useStreamingDelta,
              translatedTrimmedLen: 0,
            });
          }
          if (traceId && !requestIsFinal) {
            const ws = liveBlankTraceGetLastWsSnapshot();
            const hyp: ("upstream_ws"|"api_empty"|"client_guard"|"race")[] = [];
            if (
              ws.multiEffSpeakerFrame ||
              ws.multiLangTagFrame ||
              ws.nfFullReplace ||
              ws.hypothesisShrink ||
              ws.langFlipThisMsg
            ) {
              hyp.push("upstream_ws");
            }
            hyp.push("api_empty");
            if (liveAbortForThisRequest?.signal.aborted) hyp.push("race");
            liveBlankTraceClusterBlank({
              traceId,
              hypothesis: hyp,
              summary: {
                requestIsFinal,
                isFinalDispatch: isFinal,
                useStreamingDelta,
                streamingDeltaRequest: useStreamingDelta && !requestIsFinal,
                dispatchWords: words,
                apiPayloadChars: apiText.length,
                fullSourceChars: text.length,
                cellHadContentAtDispatch: cellHadSnapshot,
                cellCharsAtDispatch: cellBeforeSnapshot.length,
                abortedInFlight: liveAbortForThisRequest?.signal.aborted ?? false,
                liveBufferDeltaSinceDispatch: liveBufferRef.current.length - liveBufAtDispatchStart,
                wsLagMs: ws.atMs ? Date.now() - ws.atMs : null,
                multiEffLastWs: ws.multiEffSpeakerFrame,
                multiLangLastWs: ws.multiLangTagFrame,
                nfReplaceLastWs: ws.nfFullReplace,
                shrinkLastWs: ws.hypothesisShrink,
                langFlipLastWs: ws.langFlipThisMsg,
                mySeq,
                lastAppliedSeq: state.lastAppliedSeq,
                clusterLiveBlankAfterCellHadContent: cellHadSnapshot && !requestIsFinal,
                clientLikelyCauseHint:
                  liveAbortForThisRequest?.signal.aborted
                    ? "D_race_abort"
                    : "B_api_empty_or_try_fallback_chain_see_primary_api_ring",
              },
            });
          }
          return;
        }

        const transcriptScrollParent = containerRef.current?.parentElement ?? null;
        const stickyBeforeTranslatePaint = transcriptScrollerGluedBeforeGrowth(transcriptScrollParent);

        if (requestIsFinal) {
          const rawFinal = translated.trim();
          // Libre / passthrough: server already finalized; aggressive interpreter polish drops clauses and
          // confuses MT phrasing — keep whitespace hygiene only (matches dedupeConsecutiveTranslationTokens).
          const useLightweightFinalPolish =
            translationEngineHint === "libre" || translationEngineHint === "passthrough";
          let out: string;
          if (useLightweightFinalPolish) {
            out = dedupeConsecutiveTranslationTokens(rawFinal);
          } else {
            out = maybePolishTranslationForTarget(rawFinal, myTargetLang);
            if (rawFinal.length > 80 && out.length < Math.floor(rawFinal.length * 0.88)) {
              out = dedupeAdjacentParaphraseSentences(dedupeConsecutiveTranslationTokens(rawFinal));
            }
          }
          const outTrim = out.trim();
          const explicitIdx = options?.adminSnapshotLineIndex;
          const mappedIdx =
            typeof explicitIdx === "number" &&
            explicitIdx >= 0 &&
            explicitIdx < translationBufRef.current.length
              ? explicitIdx
              : adminSegmentRowIndexRef.current.get(requestSegmentId);
          const resolvedAdminIdx =
            typeof mappedIdx === "number" &&
            mappedIdx >= 0 &&
            mappedIdx < translationBufRef.current.length
              ? mappedIdx
              : null;
          // Pin admin dashboard row to this finalized segment (never overwrite the previous row when
          // Soniox endpoint finalizes without softFinalize having pushed a line yet).
          if (resolvedAdminIdx !== null) {
            translationBufRef.current[resolvedAdminIdx] = outTrim;
            onAdminSnapshotBuffersUpdatedRef.current?.();
          } else if (text.trim().length > 0) {
            const line = text.trim();
            transcriptBufRef.current.push(line);
            translationBufRef.current.push(outTrim);
            adminSegmentRowIndexRef.current.set(requestSegmentId, transcriptBufRef.current.length - 1);
            onAdminSnapshotBuffersUpdatedRef.current?.();
          }

          if (mySeq <= state.lastShownSeq) {
            emitSuspectGuardDrop();
            traceDispatchGuard(traceId, "after_fetch_before_paint", "superseded_seq_final_paint", guardSnap());
            return;
          }
          if (!transTextEl.isConnected) {
            emitSuspectGuardDrop();
            traceDispatchGuard(traceId, "after_fetch_before_paint", "dom_detached_final_paint", guardSnap());
            return;
          }

          state.lastShownSeq = mySeq;
          state.lastShownLen = out.length;
          if (segmentBoundaryGuardsRef.current) state.lastAppliedSeq = mySeq;
          applyTranslationDualSpanForSegmentMode(state, out, "final", segmentBehaviorModeRef.current);
          if (morsyUrgentUsesStableTranslationTail(segmentBehaviorModeRef.current)) {
            state.morsyArabicAccumLastEnglishCollapsed = collapseWs(text);
            clearMorsySemanticArabicFreezePending(state);
          }
          state.pendingDisplayTranslation = "";
          state.streamCommittedSource = text;
          if (!lockOnFinal) {
            state.lastConfirmedSourceTranslated = text;
          }
          if (lockOnFinal) {
            state.hardFinalRequested = true;
            state.translationLocked = true;
          }
        } else {
          if (mySeq <= state.lastShownSeq) {
            emitSuspectGuardDrop();
            traceDispatchGuard(traceId, "after_fetch_before_paint", "superseded_seq_live_paint", guardSnap());
            return;
          }
          if (!transTextEl.isConnected) {
            emitSuspectGuardDrop();
            traceDispatchGuard(traceId, "after_fetch_before_paint", "dom_detached_live_paint", guardSnap());
            return;
          }
          const out = dedupeConsecutiveTranslationTokens(translated.trim());
          if (!out.trim()) {
            if (
              translated.trim().length > 0 &&
              looksLikeUntranslatedCopy(text, translated.trim())
            ) {
              emitLiveDirectionSameLanguageFailure({
                correlationId:       directionCorrelationId,
                segmentId:           requestSegmentId,
                isFinalDispatch:     isFinal,
                sourceFullText:      text,
                translatedAfterRetries: translated.trim(),
                srcLangSent:         dispatchLang,
                tgtLangSent:         myTargetLang,
                detectedLangRef:     detectedLangRef.current,
                segmentSourceLang:   state.segmentSourceLang,
                dispatchLang,
                chosenSource,
                majorityHint,
                useStreamingDelta,
                requestIsFinal,
                paintOutcome:        "suppressed_dedupe_empty",
                hypothesisTags:      dirFailureTags(liveAbortForThisRequest?.signal.aborted ?? false),
              });
            }
            if (traceId) {
              liveBlankTracePaintSuppressed({
                traceId,
                code: "dedupe_live_empty",
                requestIsFinal,
                useStreamingDelta,
                translatedTrimmedLen: translated.trim().length,
              });
            }
            return;
          }
          const prevShown = (transTextEl.textContent ?? "").trim();
          const srcNow = collapseWs(text);
          const srcCommitted = collapseWs(state.streamCommittedSource);
          const preferPrev = shouldPreferPreviousLiveTranslation(prevShown, out, srcNow, srcCommitted);
          const chosen = preferPrev ? prevShown : out;
          const isolatedMorsyDualTailPaint =
            (morsyUrgentUsesStableTranslationTail(segmentBehaviorModeRef.current) ||
              openAiLegacy2CleanTranslationActive()) &&
            Boolean(state.transStableEl && state.transLiveEl);

          const paintLiveRemainder = isolatedMorsyDualTailPaint
              ? morsyIsolatedArabicLivePaintRemainder(state, {
                  englishCollapsed: srcNow,
                  fullArabic: chosen.trim(),
                })
              : chosen;
          if (looksLikeUntranslatedCopy(text, out)) {
            emitLiveDirectionSameLanguageFailure({
              correlationId:       directionCorrelationId,
              segmentId:           requestSegmentId,
              isFinalDispatch:     isFinal,
              sourceFullText:      text,
              translatedAfterRetries: out,
              srcLangSent:         dispatchLang,
              tgtLangSent:         myTargetLang,
              detectedLangRef:     detectedLangRef.current,
              segmentSourceLang:   state.segmentSourceLang,
              dispatchLang,
              chosenSource,
              majorityHint,
              useStreamingDelta,
              requestIsFinal,
              paintOutcome:        preferPrev ? "suppressed_prefer_prev" : "painted",
              hypothesisTags:      dirFailureTags(liveAbortForThisRequest?.signal.aborted ?? false),
            });
          }
          if (traceId && preferPrev && prevShown.length > 0 && out.trim().length > 0) {
            liveBlankTracePaintSuppressed({
              traceId,
              code: "prefer_previous_live_kept_shorter_offered",
              requestIsFinal,
              useStreamingDelta,
              translatedTrimmedLen: translated.trim().length,
              chosenWouldBeLen: out.trim().length,
              prevShownLen: prevShown.length,
              preferPrev: true,
            });
          }
          state.lastShownSeq = mySeq;
          state.lastShownLen = chosen.length;
          if (segmentBoundaryGuardsRef.current) state.lastAppliedSeq = mySeq;
          applyTranslationDualSpanForSegmentMode(
            state,
            paintLiveRemainder,
            "live",
            segmentBehaviorModeRef.current,
          );
          if (traceId) {
            liveBlankTracePaintAppliedLive({
              traceId,
              useStreamingDelta: false,
              mergedLen: paintLiveRemainder.length,
              chosenLen: chosen.length,
            });
          }
          state.pendingDisplayTranslation = "";
          state.streamCommittedSource = text;
          state.lastConfirmedSourceTranslated = text;
        }

        scrollPanel(false, "translation", stickyBeforeTranslatePaint);
      } catch {
        recordTranslationFetchException();
        /* HIPAA — never log speech context */
      } finally {
        if (
          !isFinal &&
          liveAbortForThisRequest &&
          state.liveTranslationAbort === liveAbortForThisRequest
        ) {
          state.liveTranslationAbort = null;
        }
      }
    })();
  }, [scrollPanel]);

  useEffect(() => {
    dispatchTranslationRef.current = dispatchTranslation;
  }, [dispatchTranslation]);

  const executeCanonFrozenRowTranslationImpl = useCallback(async (
    payload: CanonFrozenRowPayload,
    implOpts?: { force?: boolean },
  ) => {
    if (!translationEnabledRef.current) return;
    if (!canonWsIsolationGateNow()) return;

    const { utterance, committedText } = payload;
    const rowId = utterance.utterance_id;
    if (morsyUsesChunkTranslationV2Experiment()) {
      // Soniox native translation — baked into the frozen utterance.
      // No external API call needed.
      const nativeTx = applyChunkV2FinalGlossaryPostProcess(
        (utterance.translationText ?? "").trim(),
        committedText,
        utterance.language ?? detectedLangRef.current,
      );
      if (nativeTx.length > 0) {
        paintCanonRowTranslationIfAllowed(rowId, nativeTx, { force: true });
      }
      // No Soniox translation yet: keep what is painted. Never copy the original
      // into the translation column — late tokens are routed here by the reducer.
      return;
    }
    const sourceNorm = committedText.trim();
    if (sourceNorm.length < CANON_MIN_TRANSLATION_SOURCE_CHARS) return;

    pendingFrozenTranslationsRef.current += 1;
    pauseCanonTrialLiveForFrozenPriority(rowId);

    try {
    const st = getCanonRowTransState(rowId);
    const trialSt = getCanonTrialRowTransState(rowId);
    lockCanonRowTranslation(rowId);

    const pair = langPairRef.current;
    const sonioxHint = utterance.language ?? detectedLangRef.current;
    const morsyUrgentCanon = false;
    const sourceLang = resolveSourceLangForCanon(sourceNorm, sonioxHint, pair);
    const targetLang = targetOppositeInPair(sourceLang, pair);

    if (canonPathUsesThirdLanguagePassthrough() && morsyCanonThirdLanguagePassthrough(sourceNorm, sonioxHint, pair)) {
      paintCanonRowTranslationIfAllowed(rowId, sourceNorm, { force: true });
      st.lastFinalSource = sourceNorm;
      st.lastStableDispatched = sourceNorm;
      st.lastVolatileDispatched = sourceNorm;
      trialSt.lastFinalSource = sourceNorm;
      trialSt.lastDispatchedSource = sourceNorm;
      onAdminSnapshotBuffersUpdatedRef.current?.();
      return;
    }

    const eng = canonWsIsolationEngineRef.current;
    const existing = eng?.getRowTranslation(rowId).trim() ?? "";
    const lastFinalSource = planUsesLegacyCanonTranslationBridge(planTypeRef.current)
      ? trialSt.lastFinalSource
      : st.lastFinalSource;
    const chunkV2 = morsyUsesChunkTranslationV2Experiment();
    const pendingDelta = chunkV2
      ? extractNewStableChunk(sourceNorm, trialSt.committedSource).trim()
      : "";
    logChunkV2FrozenGate({
      rowId,
      stableLength: sourceNorm.length,
      committedSourceLength: trialSt.committedSource.length,
      pendingDeltaLength: pendingDelta.length,
      lastFinalSourceLength: lastFinalSource.length,
      sourceNormLength: sourceNorm.length,
      existingTranslationLength: existing.length,
      legacyEarlyReturnMatch: lastFinalSource === sourceNorm,
      pendingDelta,
      chunkV2,
    });
    const existingFailsOppositeContract = false;
    const skipFrozenTranslation =
      !implOpts?.force &&
      (chunkV2
        ? pendingDelta.length === 0 && existing.length >= 3
        : existing.length >= 3 &&
            lastFinalSource === sourceNorm &&
            !canonTranslationProbablyIncomplete(sourceNorm, existing) &&
            !existingFailsOppositeContract);
    if (skipFrozenTranslation) {
      onAdminSnapshotBuffersUpdatedRef.current?.();
      return;
    }

    const seq = (canonRowTranslateSeqRef.current.get(rowId) ?? 0) + 1;
    canonRowTranslateSeqRef.current.set(rowId, seq);

    const morsyChunkV2ExperimentOpts = morsyUsesChunkTranslationV2Experiment()
      ? ({ experimentalMorsyUrgentChunkTranslationV2: true } as const)
      : {};

    if (morsyUsesChunkTranslationV2Experiment()) {
      const { pendingRaw, apiText: delta } = splitChunkV2Pending(sourceNorm, trialSt.committedSource);
      let composed = trialSt.committedTranslation.trim();
      const prevCommittedSource = trialSt.committedSource;
      const prevCommittedTranslation = trialSt.committedTranslation;
      if (delta.length > 0) {
        const fetchStartedAt = Date.now();
        const requestId = nextChunkV2RequestId();
        logChunkV2Request({
          requestId,
          rowId,
          trigger: "endpoint",
          mode: "endpoint",
          sourceText: delta,
          stableText: sourceNorm,
          committedSource: trialSt.committedSource,
          pendingRaw,
          apiText: delta,
        });
        const tr = await fetchTranslation(
          delta,
          sourceLang,
          targetLang,
          (m) => translationConfigReporterRef.current(m),
          {
            isFinal: true,
            onGlossaryApplied: t => glossaryNotifyRef.current(t),
            ...(sessionIdRef.current != null && sessionIdRef.current > 0
              ? { sessionId: sessionIdRef.current }
              : {}),
            ...morsyChunkV2ExperimentOpts,
          },
        );
        if (canonRowTranslateSeqRef.current.get(rowId) !== seq) return;
        if (tr.dailyLimitReached) {
          dailyLimitShutdownRef.current(tr.dailyLimitMessage ?? DAILY_LIMIT_STOP_MESSAGE);
          return;
        }
        const translated = tr.text.trim();
        logChunkV2RawModelResponse({
          requestId,
          rowId,
          trigger: "endpoint",
          sourceText: delta,
          rawResponse: tr.text,
          mode: "endpoint",
        });
        logChunkV2Telemetry({
          trigger: "endpoint",
          sourceChars: delta.length,
          sourceWords: countChunkWords(delta),
          translatedChars: translated.length,
          requestLatencyMs: Date.now() - fetchStartedAt,
          queueWaitMs: 0,
          rowId,
        });
        if (translated.length > 0) {
          composed = appendTranslationChunk(composed, translated);
        }
      }
      trialSt.committedSource = sourceNorm;
      trialSt.committedTranslation = composed;
      validateChunkV2Invariants({
        rowId,
        committedSource: trialSt.committedSource,
        committedTranslation: trialSt.committedTranslation,
        stableText: sourceNorm,
        prevCommittedSource,
        prevCommittedTranslation,
      });
      if (composed.length > 0) {
        trialSt.liveSource = "";
        trialSt.liveTranslation = "";
        paintMorsyChunkV2Row(rowId, composed, "", "frozenFinal", { allowWhenLocked: true });
        st.lastFinalSource = sourceNorm;
        st.lastStableDispatched = sourceNorm;
        st.lastVolatileDispatched = sourceNorm;
        trialSt.lastFinalSource = sourceNorm;
        trialSt.lastDispatchedSource = sourceNorm;
      }
      onAdminSnapshotBuffersUpdatedRef.current?.();
      return;
    }

    const basicMorsyOpenAiExperimentOpts =
      !morsyUsesCleanTranslationExperiment() &&
      !morsyUsesChunkTranslationV2Experiment() &&
      morsyUrgentAttachOpenAiExperimentRef.current
        ? ({ experimentalBasicMorsyOpenAiOnly: true } as const)
        : {};

    let translated = "";
    {
      for (let attempt = 0; attempt < 2; attempt++) {
        const tr = await fetchTranslation(
          sourceNorm,
          sourceLang,
          targetLang,
          (m) => translationConfigReporterRef.current(m),
          {
            isFinal: true,
            ...(sessionIdRef.current != null && sessionIdRef.current > 0
              ? { sessionId: sessionIdRef.current }
              : {}),
            ...morsyChunkV2ExperimentOpts,
            ...basicMorsyOpenAiExperimentOpts,
            ...trialCanonFetchOpts(),
          },
        );
        if (tr.dailyLimitReached) {
          dailyLimitShutdownRef.current(tr.dailyLimitMessage ?? DAILY_LIMIT_STOP_MESSAGE);
          return;
        }
        translated = tr.text.trim();
        if (translated.length > 0) break;
        if (attempt === 0) await new Promise<void>(res => setTimeout(res, 450));
      }
    }

    if (canonRowTranslateSeqRef.current.get(rowId) !== seq) return;

    if (
      translated.length > 0 &&
      looksLikeUntranslatedCopy(sourceNorm, translated)
    ) {
      const trOpp = await fetchTranslation(
        sourceNorm,
        targetLang,
        sourceLang,
        (m) => translationConfigReporterRef.current(m),
        {
          isFinal: true,
          ...(sessionIdRef.current != null && sessionIdRef.current > 0
            ? { sessionId: sessionIdRef.current }
            : {}),
          ...basicMorsyOpenAiExperimentOpts,
          ...trialCanonFetchOpts(),
        },
      );
      if (trOpp.dailyLimitReached) {
        dailyLimitShutdownRef.current(trOpp.dailyLimitMessage ?? DAILY_LIMIT_STOP_MESSAGE);
        return;
      }
      if (trOpp.text.trim().length > 0 && !looksLikeUntranslatedCopy(sourceNorm, trOpp.text)) {
        translated = trOpp.text.trim();
      }
    }

    if (canonRowTranslateSeqRef.current.get(rowId) !== seq) return;

    const frozenAcceptable = true;

    if (translated.length > 0 && frozenAcceptable) {
      paintCanonRowTranslationIfAllowed(rowId, translated, { force: true });
      st.lastFinalSource = sourceNorm;
      st.lastStableDispatched = sourceNorm;
      st.lastVolatileDispatched = sourceNorm;
      trialSt.lastFinalSource = sourceNorm;
      trialSt.lastDispatchedSource = sourceNorm;
      morsyCanonFrozenRetryCountRef.current.delete(rowId);
    } else if (!implOpts?.force) {
      const tries = (morsyCanonFrozenRetryCountRef.current.get(rowId) ?? 0) + 1;
      morsyCanonFrozenRetryCountRef.current.set(rowId, tries);
      st.locked = false;
      trialSt.locked = false;
    }
    onAdminSnapshotBuffersUpdatedRef.current?.();
    } finally {
      pendingFrozenTranslationsRef.current = Math.max(0, pendingFrozenTranslationsRef.current - 1);
    }
  }, [
    clearCanonRowTranslation,
    getCanonRowTransState,
    getCanonTrialRowTransState,
    lockCanonRowTranslation,
    pauseCanonTrialLiveForFrozenPriority,
    paintCanonRowTranslationIfAllowed,
    paintMorsyCanonFinalRowTranslation,
    paintMorsyChunkV2Row,
  ]);

  const enqueueMorsyCanonFrozenTranslationRef = useRef<
    (payload: CanonFrozenRowPayload, force?: boolean) => void
  >(() => {});

  const drainMorsyCanonFrozenQueue = useCallback(async () => {
    if (morsyCanonFrozenQueueDrainingRef.current) return;
    morsyCanonFrozenQueueDrainingRef.current = true;
    try {
      while (morsyCanonFrozenQueueRef.current.length > 0) {
        const item = morsyCanonFrozenQueueRef.current.shift()!;
        morsyCanonFrozenQueuedIdsRef.current.delete(item.payload.utterance.utterance_id);
        await executeCanonFrozenRowTranslationImpl(item.payload, { force: item.force });
      }
    } finally {
      morsyCanonFrozenQueueDrainingRef.current = false;
    }
  }, [executeCanonFrozenRowTranslationImpl]);

  const enqueueMorsyCanonFrozenTranslation = useCallback((
    payload: CanonFrozenRowPayload,
    force = false,
  ) => {
    const rowId = payload.utterance.utterance_id;
    const committed = payload.committedText.trim();
    const wordCount = committed.split(/\s+/).filter(Boolean).length;
    if (wordCount > 0 && wordCount <= 4) {
      const q = morsyCanonFrozenQueueRef.current;
      const existingIdx = q.findIndex(i => i.payload.utterance.utterance_id === rowId);
      if (existingIdx >= 0) {
        q.splice(existingIdx, 1);
        morsyCanonFrozenQueuedIdsRef.current.delete(rowId);
      }
      void executeCanonFrozenRowTranslationImpl(payload, { force });
      return;
    }

    const q = morsyCanonFrozenQueueRef.current;
    const existingIdx = q.findIndex(i => i.payload.utterance.utterance_id === rowId);
    if (existingIdx >= 0) {
      q[existingIdx] = {
        payload,
        force: force || q[existingIdx]!.force,
      };
    } else {
      q.push({ payload, force });
      morsyCanonFrozenQueuedIdsRef.current.add(rowId);
    }
    void drainMorsyCanonFrozenQueue();
  }, [drainMorsyCanonFrozenQueue, executeCanonFrozenRowTranslationImpl]);

  useEffect(() => {
    enqueueMorsyCanonFrozenTranslationRef.current = enqueueMorsyCanonFrozenTranslation;
  }, [enqueueMorsyCanonFrozenTranslation]);

  const dispatchCanonFrozenRowTranslation = useCallback((payload: CanonFrozenRowPayload) => {
    if (morsyUrgentCanonLivePathNow()) {
      enqueueMorsyCanonFrozenTranslation(payload);
      return;
    }
    if (trialOpenAiConcurrentTranslationsRef.current < TRIAL_OPENAI_MAX_CONCURRENT) {
      trialOpenAiConcurrentTranslationsRef.current++;
      void executeCanonFrozenRowTranslationImpl(payload).finally(() => {
        trialOpenAiConcurrentTranslationsRef.current = Math.max(
          0,
          trialOpenAiConcurrentTranslationsRef.current - 1,
        );
      });
    } else {
      // Queue it like Hetzner does — backfill scanner will pick it up
      enqueueMorsyCanonFrozenTranslation(payload);
    }
  }, [enqueueMorsyCanonFrozenTranslation, executeCanonFrozenRowTranslationImpl]);

  const scanMorsyCanonBlankFrozenTranslations = useCallback(() => {
    if (!translationEnabledRef.current || !isRecRef.current) return;
    if (!canonWsIsolationGateNow()) return;
    const now = Date.now();
    if (now - morsyCanonBackfillLastMsRef.current < 1200) return;
    morsyCanonBackfillLastMsRef.current = now;

    const eng = canonWsIsolationEngineRef.current;
    if (!eng) return;
    const proj = eng.getTranscriptProjection();
    for (const row of proj.rows) {
      if (!row.finalized) continue;
      const committed = row.committedText.trim();
      if (committed.length < CANON_MIN_TRANSLATION_SOURCE_CHARS) continue;
      const tr = eng.getRowTranslation(row.row_id).trim();
      if (tr.length > 0) continue;
      if (morsyCanonFrozenQueuedIdsRef.current.has(row.row_id)) continue;
      const tries = morsyCanonFrozenRetryCountRef.current.get(row.row_id) ?? 0;
      if (tries >= MORSY_CANON_FROZEN_MAX_BACKFILL_RETRIES) continue;
      enqueueMorsyCanonFrozenTranslation(
        {
          utterance: {
            utterance_id: row.row_id,
            finalTokens: [],
            nonFinalTokens: [],
            speaker: row.speaker,
            language: row.language,
            is_final: true,
          },
          lineIndex: 0,
          committedText: committed,
        },
        true,
      );
    }
  }, [enqueueMorsyCanonFrozenTranslation]);

  const executeCanonDualBufferTranslation = useCallback(async (
    payload: CanonRowDualBufferPayload,
    opts: {
      channel: "stable" | "volatile" | "endpoint";
      sourceText: string;
      endpointFinal?: boolean;
    },
  ) => {
    if (!translationEnabledRef.current) return;
    if (!canonWsIsolationGateNow()) return;
    if (!isRecRef.current && opts.channel !== "endpoint") return;

    const rowId = payload.utterance.utterance_id;
    const rowState = getCanonRowTransState(rowId);
    if (rowState.locked) return;

    const sourceNow = opts.sourceText.trim();
    if (sourceNow.length < 3) return;

    if (opts.channel === "stable" && rowState.stableDebounceTimer !== null) {
      clearTimeout(rowState.stableDebounceTimer);
      rowState.stableDebounceTimer = null;
    }
    if (opts.channel === "endpoint") {
      if (rowState.stableDebounceTimer !== null) {
        clearTimeout(rowState.stableDebounceTimer);
        rowState.stableDebounceTimer = null;
      }
      rowState.stableAbort?.abort();
      rowState.volatileAbort?.abort();
    }

    rowState.lastPendingLang = payload.utterance.language;
    if (opts.channel === "stable") {
      rowState.lastPendingStable = sourceNow;
    } else {
      rowState.lastPendingVisible = sourceNow;
    }

    const abortRef = opts.channel === "volatile" ? "volatileAbort" : "stableAbort";
    const seqRef = opts.channel === "volatile" ? "volatileSeq" : "stableSeq";
    rowState[abortRef]?.abort();
    const ac = new AbortController();
    rowState[abortRef] = ac;
    const seq = ++rowState[seqRef];

    const pair = langPairRef.current;
    const sonioxHint = rowState.lastPendingLang ?? detectedLangRef.current;
    const sourceLang = resolveSourceLangForCanon(sourceNow, sonioxHint, pair);
    const targetLang = targetOppositeInPair(sourceLang, pair);
    const requestIsFinal = opts.endpointFinal === true;

    const basicMorsyOpenAiExperimentOpts =
      morsyUrgentAttachOpenAiExperimentRef.current
        ? ({ experimentalBasicMorsyOpenAiOnly: true } as const)
        : {};

    const morsyIntercallEmbeddedEnglishPromptOpts = morsyUrgentEmbeddedEnglishFetchOpts();

    const eng = canonWsIsolationEngineRef.current;
    const prevShown = eng?.getRowTranslation(rowId).trim() ?? "";
    const lastDispatched =
      opts.channel === "stable" ? rowState.lastStableDispatched : rowState.lastVolatileDispatched;

    try {
      const tr = await fetchTranslation(
        sourceNow,
        sourceLang,
        targetLang,
        (m) => translationConfigReporterRef.current(m),
        {
          isFinal: requestIsFinal,
          signal: ac.signal,
          onGlossaryApplied: t => glossaryNotifyRef.current(t),
          ...(sessionIdRef.current != null && sessionIdRef.current > 0
            ? { sessionId: sessionIdRef.current }
            : {}),
          ...basicMorsyOpenAiExperimentOpts,
          ...morsyIntercallEmbeddedEnglishPromptOpts,
        },
      );
      if (rowState.locked || rowState[seqRef] !== seq) return;
      if (tr.dailyLimitReached) {
        dailyLimitShutdownRef.current(tr.dailyLimitMessage ?? DAILY_LIMIT_STOP_MESSAGE);
        return;
      }
      const next = tr.text.trim();
      if (!next.length) return;
      const sourceGrewMaterially =
        countWords(sourceNow) >= countWords(lastDispatched) + 3;
      if (
        !requestIsFinal &&
        !sourceGrewMaterially &&
        prevShown.length > 0 &&
        shouldPreferPreviousLiveTranslation(
          prevShown,
          next,
          sourceNow,
          lastDispatched,
        )
      ) {
        return;
      }
      if (opts.channel === "stable") {
        rowState.lastStableDispatched = sourceNow;
      } else {
        rowState.lastVolatileDispatched = sourceNow;
      }
      if (requestIsFinal) {
        rowState.lastFinalSource = sourceNow;
        rowState.lastStableDispatched = sourceNow;
        rowState.lastVolatileDispatched = sourceNow;
      }
      paintCanonRowTranslationIfAllowed(rowId, next, requestIsFinal ? { force: true } : undefined);
    } catch {
      /* abort / network — keep prior stable preview */
    }
  }, [getCanonRowTransState, paintCanonRowTranslationIfAllowed]);

  const dispatchCanonStableGrow = useCallback((payload: CanonRowDualBufferPayload) => {
    if (!translationEnabledRef.current) return;
    if (!canonWsIsolationGateNow()) return;
    if (!isRecRef.current) return;

    const rowId = payload.utterance.utterance_id;
    const st = getCanonRowTransState(rowId);
    if (st.locked) return;

    const stable = payload.stableText.trim();
    if (stable.length < 3) return;

    st.lastPendingStable = stable;
    st.lastPendingLang = payload.utterance.language;

    if (st.stableDebounceTimer !== null) clearTimeout(st.stableDebounceTimer);
    st.stableDebounceTimer = setTimeout(() => {
      st.stableDebounceTimer = null;
      const eng = canonWsIsolationEngineRef.current;
      const snap = eng?.getRowDualBuffer(rowId);
      const fresh = getCanonRowTransState(rowId);
      const sourceText = snap?.stableText.trim() || fresh.lastPendingStable;
      if (sourceText.length < CANON_MIN_TRANSLATION_SOURCE_CHARS) return;
      void executeCanonDualBufferTranslation(snap ?? payload, {
        channel: "stable",
        sourceText,
      });
    }, CANON_STABLE_TRANSLATION_DEBOUNCE_MS);
  }, [executeCanonDualBufferTranslation, getCanonRowTransState]);

  const dispatchCanonVolatilePulse = useCallback((payload: CanonRowDualBufferPayload) => {
    if (!translationEnabledRef.current) return;
    if (!canonWsIsolationGateNow()) return;
    if (!isRecRef.current) return;

    const rowId = payload.utterance.utterance_id;
    const st = getCanonRowTransState(rowId);
    if (st.locked) return;

    const visible = payload.visibleText.trim();
    if (visible.length < 3) return;
    if (visible === st.lastVolatileDispatched) return;
    if (payload.volatileTail.trim().length < 3) return;

    const eng = canonWsIsolationEngineRef.current;
    const snap = eng?.getRowDualBuffer(rowId);
    const sourceText = snap?.visibleText.trim() || visible;
    if (sourceText === st.lastVolatileDispatched) return;

    void executeCanonDualBufferTranslation(snap ?? payload, {
      channel: "volatile",
      sourceText,
    });
  }, [executeCanonDualBufferTranslation, getCanonRowTransState]);

  const dispatchCanonActiveRowTranslationFlush = useCallback((payload: CanonRowDualBufferPayload) => {
    const rowId = payload.utterance.utterance_id;
    setTimeout(() => {
      const eng = canonWsIsolationEngineRef.current;
      const snap = eng?.getRowDualBuffer(rowId);
      const visible = snap?.visibleText.trim() ?? payload.visibleText.trim();
      const stable = snap?.stableText.trim() ?? payload.stableText.trim();
      const sourceText = visible.length >= stable.length ? visible : stable;
      if (sourceText.length < CANON_MIN_TRANSLATION_SOURCE_CHARS) return;
      void executeCanonDualBufferTranslation(
        snap ?? payload,
        { channel: "endpoint", sourceText, endpointFinal: true },
      );
    }, INTERCALL_ENDPOINT_FINALIZE_GRACE_MS);
  }, [executeCanonDualBufferTranslation]);

  const executeCanonTrialRowTranslation = useCallback(async (
    payload: CanonRowDualBufferPayload,
    opts: { sourceText: string; isFinal: boolean },
  ) => {
    if (!translationEnabledRef.current) return;
    if (!canonWsIsolationGateNow()) return;
    if (!isRecRef.current && !opts.isFinal) return;

    const rowId = payload.utterance.utterance_id;
    const rowState = getCanonTrialRowTransState(rowId);
    if (rowState.locked && !opts.isFinal) return;

    const sourceNow = opts.sourceText.trim();
    if (sourceNow.length < CANON_MIN_TRANSLATION_SOURCE_CHARS) return;

    rowState.lastPendingLang = payload.utterance.language;

    const pair = langPairRef.current;
    const sonioxHint = rowState.lastPendingLang ?? detectedLangRef.current;
    const eng = canonWsIsolationEngineRef.current;

    const morsyUrgentCanonFetchOpts = () => trialCanonFetchOpts();

    const runFinalFetch = async (finalSource: string) => {
      rowState.endpointFinalInFlight = true;
      rowState.liveFetchGeneration += 1;
      rowState.pendingLiveSource = null;
      rowState.pendingLivePayload = null;
      rowState.liveAbort?.abort();
      rowState.liveAbort = null;
      rowState.liveInFlight = false;
      if (rowState.debounceTimer !== null) {
        clearTimeout(rowState.debounceTimer);
        rowState.debounceTimer = null;
      }
      if (rowState.maxWaitTimer !== null) {
        clearTimeout(rowState.maxWaitTimer);
        rowState.maxWaitTimer = null;
      }

      const sourceLang = resolveSourceLangForCanon(finalSource, sonioxHint, pair);
      const targetLang = targetOppositeInPair(sourceLang, pair);

      try {
        if (canonPathUsesThirdLanguagePassthrough() && morsyCanonThirdLanguagePassthrough(finalSource, sonioxHint, pair)) {
          rowState.lastDispatchedSource = finalSource;
          rowState.lastFinalSource = finalSource;
          paintCanonRowTranslationIfAllowed(rowId, finalSource, { force: true });
          return;
        }

        const fetchStartedAt = Date.now();
        const fetchOpts = {
          isFinal: true,
          ...(sessionIdRef.current != null && sessionIdRef.current > 0
            ? { sessionId: sessionIdRef.current }
            : {}),
          ...morsyUrgentCanonFetchOpts(),
        };
        const tr = await fetchTranslation(
              finalSource,
              sourceLang,
              targetLang,
              (m) => translationConfigReporterRef.current(m),
              fetchOpts,
            );
        if (tr.dailyLimitReached) {
          dailyLimitShutdownRef.current(tr.dailyLimitMessage ?? DAILY_LIMIT_STOP_MESSAGE);
          return;
        }
        const next = tr.text.trim();
        if (!next.length) {
          return;
        }
        const previousRenderedFinal =
          canonWsIsolationEngineRef.current?.getRowTranslation(rowId).trim() ?? "";
        rowState.lastDispatchedSource = finalSource;
        rowState.lastFinalSource = finalSource;
        morsyCanonFrozenRetryCountRef.current.delete(rowId);
        if (canonCleanStackLiveReconcile()) {
          paintMorsyCanonFinalRowTranslation(rowId, finalSource, next);
        } else {
          paintCanonRowTranslationIfAllowed(rowId, next, { force: true });
        }
        if (
          !morsyUsesCleanTranslationExperiment() &&
          !morsyUsesChunkTranslationV2Experiment()
        ) {
          const translationRenderedFinal =
            canonWsIsolationEngineRef.current?.getRowTranslation(rowId).trim() ?? "";
          logCanonAnchoringLiveUpdate({
            seq: nextCanonAnchoringLiveSeq(),
            rowId,
            phase: "final_update",
            requestLatencyMs: Date.now() - fetchStartedAt,
            visibleTextSent: finalSource,
            stableTextAtDispatch: finalSource,
            stableTextAtResponse: finalSource,
            volatileTailAtDispatch: "",
            translationReturned: next,
            translationRendered: translationRenderedFinal,
            prefixLockApplied: false,
            previousRendered: previousRenderedFinal,
            divergences: {
              composedDiffersFromReturned: false,
              renderedDiffersFromReturned: translationRenderedFinal.trim() !== next.trim(),
              renderedDiffersFromComposed: translationRenderedFinal.trim() !== next.trim(),
              stableGrewDuringFetch: false,
              visibleIncludesVolatileTail: false,
            },
          });
        }
      } catch {
        /* network */
      } finally {
        rowState.endpointFinalInFlight = false;
      }
    };

    if (opts.isFinal) {
      await runFinalFetch(sourceNow);
      return;
    }

    rowState.pendingLiveSource = sourceNow;
    rowState.pendingLivePayload = payload;
    if (rowState.liveInFlight) return;

    rowState.liveInFlight = true;
    try {
      while (!rowState.locked) {
        const pendingSource = rowState.pendingLiveSource;
        const pendingPayload = rowState.pendingLivePayload ?? payload;
        if (!pendingSource || pendingSource.length < CANON_MIN_TRANSLATION_SOURCE_CHARS) break;
        rowState.pendingLiveSource = null;
        rowState.pendingLivePayload = null;

        const liveSource = pendingSource.trim();
        if (liveSource.length < CANON_MIN_TRANSLATION_SOURCE_CHARS) {
          if (!rowState.pendingLiveSource) break;
          continue;
        }
        const sourceLang = resolveSourceLangForCanon(liveSource, sonioxHint, pair);
        const targetLang = targetOppositeInPair(sourceLang, pair);
        const prevShown = eng?.getRowTranslation(rowId).trim() ?? "";
        const dualSnap = eng?.getRowDualBuffer(rowId);
        const stableText = (dualSnap?.stableText ?? pendingPayload.stableText).trim();
        const volatileTailAtDispatch = (dualSnap?.volatileTail ?? pendingPayload.volatileTail ?? "").trim();
        const morsyUrgent = false;
        const morsyClean = usesCleanMtTranslationStack();
        const morsyCleanLive = canonCleanStackLiveReconcile();
        const morsyChunkV2 = morsyUsesChunkTranslationV2Experiment();
        const morsyCanonIntercallLive = false;

        if (
          (morsyCanonIntercallLive || canonPathUsesThirdLanguagePassthrough()) &&
          morsyCanonThirdLanguagePassthrough(liveSource, sonioxHint, pair)
        ) {
          rowState.lastDispatchedSource = liveSource;
          paintCanonRowTranslationIfAllowed(rowId, liveSource);
          if (!rowState.pendingLiveSource) break;
          continue;
        }

        // Stable-source fetch + visible-text paint: lock finalized translation prefix, refine live tail.
        const morsyPrefixLive = morsyCleanLive;
        const canonAnchoringDiag = !morsyCleanLive && !morsyChunkV2;
        const stableTextAtDispatch = stableText;
        const visibleTextSent = liveSource;
        const anchoringSeq = canonAnchoringDiag ? nextCanonAnchoringLiveSeq() : 0;
        const prefixBeforePaint: MorsyCanonTranslationPrefixState = {
          lockedStableSource: rowState.lockedStableSource,
          lockedTranslationPrefix: rowState.lockedTranslationPrefix,
        };

        rowState.liveAbort?.abort();
        const ac = new AbortController();
        rowState.liveAbort = ac;
        const liveFetchGeneration = rowState.liveFetchGeneration;

        try {
          const fetchStartedAt = Date.now();
          const liveFetchOpts = {
            isFinal: false,
            signal: ac.signal,
            onGlossaryApplied: (terms: string[]) => glossaryNotifyRef.current(terms),
            ...(sessionIdRef.current != null && sessionIdRef.current > 0
              ? { sessionId: sessionIdRef.current }
              : {}),
            ...morsyUrgentCanonFetchOpts(),
          };
          const tr = morsyCanonIntercallLive
            ? await fetchMorsyCanonOppositeTranslation(
                liveSource,
                sourceLang,
                targetLang,
                (m) => translationConfigReporterRef.current(m),
                liveFetchOpts,
              )
            : await fetchTranslation(
                liveSource,
                sourceLang,
                targetLang,
                (m) => translationConfigReporterRef.current(m),
                liveFetchOpts,
              );
          if (rowState.locked) break;
          if (liveFetchGeneration !== rowState.liveFetchGeneration || rowState.endpointFinalInFlight) {
            if (!rowState.pendingLiveSource) break;
            continue;
          }
          if (tr.dailyLimitReached) {
            dailyLimitShutdownRef.current(tr.dailyLimitMessage ?? DAILY_LIMIT_STOP_MESSAGE);
            break;
          }
          const next = tr.text.trim();
          if (!next.length) {
            if (!rowState.pendingLiveSource) break;
            continue;
          }
          const dualSnapAtResponse = eng?.getRowDualBuffer(rowId);
          const stableTextAtResponse = (dualSnapAtResponse?.stableText ?? stableTextAtDispatch).trim();
          const visibleAtResponse = (dualSnapAtResponse?.visibleText ?? liveSource).trim();
          const translationReturned = next;
          let paintApplied: ReturnType<typeof applyMorsyCanonLiveTranslationPaint> | null = null;
          const paintCandidate = morsyPrefixLive
            ? (paintApplied = applyMorsyCanonLiveTranslationPaint(
                {
                  lockedStableSource: rowState.lockedStableSource,
                  lockedTranslationPrefix: rowState.lockedTranslationPrefix,
                },
                stableTextAtDispatch,
                visibleAtResponse,
                translationReturned,
              )).composed
            : translationReturned;
          const rejected =
            (!morsyCleanLive &&
              !morsyCanonIntercallLive &&
              prevShown.length > 0 &&
              shouldRejectLegacyCanonTrialLiveTranslation(
                prevShown,
                paintCandidate,
                liveSource,
                rowState.lastDispatchedSource,
              )) ||
            (morsyCanonIntercallLive &&
              morsyCanonTranslationViolatesOppositeContract(liveSource, paintCandidate, targetLang));
          if (rejected) {
            if (canonAnchoringDiag) {
              logCanonAnchoringLiveUpdate({
                seq: anchoringSeq,
                rowId,
                phase: "live_rejected",
                requestLatencyMs: Date.now() - fetchStartedAt,
                visibleTextSent,
                stableTextAtDispatch,
                stableTextAtResponse,
                volatileTailAtDispatch,
                translationReturned,
                translationRendered: prevShown,
                prefixLockApplied: morsyPrefixLive,
                ...(paintApplied && morsyPrefixLive
                  ? {
                      prefixLock: buildPrefixLockPaintMeta(prefixBeforePaint, paintApplied.prefixState, {
                        locked: paintApplied.locked,
                        live: paintApplied.live,
                        composed: paintApplied.composed,
                      }),
                    }
                  : {}),
                previousRendered: prevShown,
                divergences: {
                  composedDiffersFromReturned:
                    morsyPrefixLive && paintApplied
                      ? paintApplied.composed.trim() !== translationReturned.trim()
                      : false,
                  renderedDiffersFromReturned: prevShown.trim() !== translationReturned.trim(),
                  renderedDiffersFromComposed:
                    morsyPrefixLive && paintApplied
                      ? prevShown.trim() !== paintApplied.composed.trim()
                      : false,
                  stableGrewDuringFetch:
                    stableTextAtResponse.length > stableTextAtDispatch.length &&
                    (stableTextAtDispatch.length === 0 ||
                      stableTextAtResponse.startsWith(stableTextAtDispatch)),
                  visibleIncludesVolatileTail:
                    visibleTextSent.trim().length > stableTextAtDispatch.trim().length,
                },
                rejectReason: morsyCanonIntercallLive
                  ? "morsy_opposite_language_contract"
                  : "legacy_canon_shrink_guard",
              });
            }
            if (!rowState.pendingLiveSource) break;
            continue;
          }
          rowState.lastDispatchedSource = liveSource;
          if (morsyPrefixLive) {
            paintMorsyCanonLiveRowTranslation(
              rowId,
              stableTextAtDispatch,
              visibleAtResponse,
              translationReturned,
            );
          } else {
            paintCanonRowTranslationIfAllowed(rowId, translationReturned);
          }
          if (canonAnchoringDiag) {
            const translationRendered = eng?.getRowTranslation(rowId).trim() ?? "";
            const prefixAfterPaint: MorsyCanonTranslationPrefixState = {
              lockedStableSource: rowState.lockedStableSource,
              lockedTranslationPrefix: rowState.lockedTranslationPrefix,
            };
            const composedBeforePaint = paintApplied?.composed ?? translationReturned;
            logCanonAnchoringLiveUpdate({
              seq: anchoringSeq,
              rowId,
              phase: "live_update",
              requestLatencyMs: Date.now() - fetchStartedAt,
              visibleTextSent,
              stableTextAtDispatch,
              stableTextAtResponse,
              volatileTailAtDispatch,
              translationReturned,
              translationRendered,
              prefixLockApplied: morsyPrefixLive,
              ...(paintApplied && morsyPrefixLive
                ? {
                    prefixLock: buildPrefixLockPaintMeta(prefixBeforePaint, prefixAfterPaint, {
                      locked: paintApplied.locked,
                      live: paintApplied.live,
                      composed: paintApplied.composed,
                    }),
                  }
                : {}),
              previousRendered: prevShown,
              divergences: {
                composedDiffersFromReturned: composedBeforePaint.trim() !== translationReturned.trim(),
                renderedDiffersFromReturned: translationRendered.trim() !== translationReturned.trim(),
                renderedDiffersFromComposed: translationRendered.trim() !== composedBeforePaint.trim(),
                stableGrewDuringFetch:
                  stableTextAtResponse.length > stableTextAtDispatch.length &&
                  (stableTextAtDispatch.length === 0 ||
                    stableTextAtResponse.startsWith(stableTextAtDispatch)),
                visibleIncludesVolatileTail:
                  visibleTextSent.trim().length > stableTextAtDispatch.trim().length,
              },
            });
          }
        } catch {
          /* abort / network — drain pending if any */
        }

        if (!rowState.pendingLiveSource) break;
      }
    } finally {
      rowState.liveInFlight = false;
      rowState.liveAbort = null;
      if (rowState.pendingLiveSource && !rowState.locked) {
        const followPayload = rowState.pendingLivePayload ?? payload;
        const followSource = rowState.pendingLiveSource;
        rowState.pendingLiveSource = null;
        rowState.pendingLivePayload = null;
        void executeCanonTrialRowTranslation(followPayload, {
          sourceText: followSource,
          isFinal: false,
        });
      }
    }
  }, [
    getCanonTrialRowTransState,
    paintCanonRowTranslationIfAllowed,
    paintMorsyCanonLiveRowTranslation,
    paintMorsyCanonFinalRowTranslation,
  ]);

  const executeMorsyChunkV2Translation = useCallback(async (
    payload: CanonRowDualBufferPayload,
    opts: {
      mode: "stable" | "live" | "endpoint";
      firstChunk?: boolean;
      debounceFlush?: boolean;
    },
  ) => {
    if (!translationEnabledRef.current) return;
    if (!canonWsIsolationGateNow()) return;
    if (!isRecRef.current && opts.mode !== "endpoint") return;

    const rowId = payload.utterance.utterance_id;
    const rowState = getCanonTrialRowTransState(rowId);
    const firstChunk = opts.firstChunk === true;
    const debounceFlush = opts.debounceFlush === true;
    if (rowState.locked && opts.mode !== "endpoint") {
      logChunkV2ExecuteGate({
        rowId,
        mode: opts.mode,
        rejected: true,
        reason: "row_locked",
        locked: true,
      });
      return;
    }

    rowState.chunkPendingPayload = payload;
    if (opts.mode === "stable") rowState.chunkPendingStable = true;
    if (opts.mode === "live") rowState.chunkPendingLive = true;
    if (opts.mode === "endpoint") rowState.chunkPendingEndpoint = true;
    if (rowState.chunkInFlight) {
      logChunkV2ExecuteGate({
        rowId,
        mode: opts.mode,
        rejected: true,
        reason: "chunkInFlight",
        chunkInFlight: true,
        locked: rowState.locked,
      });
      if (
        !rowState.locked &&
        opts.mode === "stable" &&
        (debounceFlush || firstChunk)
      ) {
        const retryPayload = rowState.chunkPendingPayload ?? payload;
        setTimeout(() => {
          void executeMorsyChunkV2TranslationRef.current(retryPayload, opts);
        }, CANON_TRIAL_LIVE_TRANSLATION_DEBOUNCE_MS);
      }
      return;
    }

    if (rowState.chunkQueueEnqueuedAt === 0) {
      rowState.chunkQueueEnqueuedAt = Date.now();
    }
    rowState.chunkInFlight = true;
    const pair = langPairRef.current;
    const eng = canonWsIsolationEngineRef.current;
    const queueWaitMs = Date.now() - rowState.chunkQueueEnqueuedAt;

    const commitStableChunk = async (
      pendingPayload: CanonRowDualBufferPayload,
      selection: {
        chunk: string;
        trigger: ChunkV2TranslateTrigger;
        sourceSpanLength: number;
        pendingRaw: string;
        apiText: string;
      },
      stableText: string,
      endpointFinal: boolean,
    ): Promise<boolean> => {
      const sourceToTranslate = selection.chunk;
      if (!sourceToTranslate.trim()) return false;

      rowState.chunkAbort?.abort();
      const ac = new AbortController();
      rowState.chunkAbort = ac;
      const sonioxHint = rowState.lastPendingLang ?? pendingPayload.utterance.language ?? detectedLangRef.current;
      const sourceLang = resolveSourceLangForCanon(sourceToTranslate, sonioxHint, pair);
      const targetLang = targetOppositeInPair(sourceLang, pair);
      const fetchStartedAt = Date.now();
      const requestId = nextChunkV2RequestId();
      logChunkV2Request({
        requestId,
        rowId,
        trigger: selection.trigger,
        mode: opts.mode,
        sourceText: sourceToTranslate,
        stableText,
        committedSource: rowState.committedSource,
        pendingRaw: selection.pendingRaw,
        apiText: selection.apiText,
      });

      try {
        const tr = await fetchTranslation(
          sourceToTranslate,
          sourceLang,
          targetLang,
          (m) => translationConfigReporterRef.current(m),
          {
            isFinal: endpointFinal,
            signal: ac.signal,
            onGlossaryApplied: t => glossaryNotifyRef.current(t),
            ...(sessionIdRef.current != null && sessionIdRef.current > 0
              ? { sessionId: sessionIdRef.current }
              : {}),
            experimentalMorsyUrgentChunkTranslationV2: true,
          },
        );
        if (rowState.locked && opts.mode !== "endpoint") return false;
        if (tr.dailyLimitReached) {
          dailyLimitShutdownRef.current(tr.dailyLimitMessage ?? DAILY_LIMIT_STOP_MESSAGE);
          return false;
        }
        const next = tr.text.trim();
        logChunkV2RawModelResponse({
          requestId,
          rowId,
          trigger: selection.trigger,
          sourceText: sourceToTranslate,
          rawResponse: tr.text,
          mode: opts.mode,
        });
        const requestLatencyMs = Date.now() - fetchStartedAt;
        logChunkV2Telemetry({
          trigger: selection.trigger,
          sourceChars: sourceToTranslate.length,
          sourceWords: countChunkWords(sourceToTranslate),
          translatedChars: next.length,
          requestLatencyMs,
          queueWaitMs,
          rowId,
        });
        if (!next.length) return false;

        const prevCommittedSource = rowState.committedSource;
        const prevCommittedTranslation = rowState.committedTranslation;
        rowState.committedTranslation = appendTranslationChunk(
          rowState.committedTranslation,
          next,
        );
        rowState.committedSource = advanceCommittedSource(
          rowState.committedSource,
          stableText,
          selection.sourceSpanLength,
        );
        validateChunkV2Invariants({
          rowId,
          committedSource: rowState.committedSource,
          committedTranslation: rowState.committedTranslation,
          stableText,
          prevCommittedSource,
          prevCommittedTranslation,
        });
        rowState.lastCommitTs = Date.now();
        rowState.liveSource = "";
        rowState.liveTranslation = "";
        paintMorsyChunkV2Row(rowId, rowState.committedTranslation, "", "commitStableChunk");
        return true;
      } catch {
        return false;
      }
    };

    try {
      rowState.chunkPendingStable = false;
      rowState.chunkPendingLive = false;
      rowState.chunkPendingEndpoint = false;

      const pendingPayload = rowState.chunkPendingPayload ?? payload;
      rowState.lastPendingLang = pendingPayload.utterance.language;
      const snap = eng?.getRowDualBuffer(rowId);
      const stableText = (snap?.stableText ?? pendingPayload.stableText).trim();
      const { pendingRaw, apiText: pending } = splitChunkV2Pending(stableText, rowState.committedSource);

      const chunkSelection = (
        trigger: ChunkV2TranslateTrigger,
        chunk: string,
      ) => ({
        chunk,
        trigger,
        sourceSpanLength: pendingRaw.length,
        pendingRaw,
        apiText: pending,
      });

      if (opts.mode === "endpoint") {
        if (pending.length > 0) {
          await commitStableChunk(
            snap ?? pendingPayload,
            chunkSelection("endpoint", pending),
            stableText,
            true,
          );
        }
        rowState.committedSource = stableText;
        rowState.lastFinalSource = stableText;
        rowState.lastDispatchedSource = stableText;
        rowState.chunkEndpointFinalized = true;
        paintMorsyChunkV2Row(rowId, rowState.committedTranslation, "", "endpointFinal");
      } else if (opts.mode === "stable" && pending.length > 0) {
        const selection =
          selectPendingStableDelta({
            pending,
            committedSource: rowState.committedSource,
            firstChunk,
            debounceFlush,
          }) ??
          (debounceFlush || firstChunk
            ? { chunk: pending, trigger: (firstChunk ? "first_chunk" : "debounce") as ChunkV2TranslateTrigger }
            : null);
        if (selection) {
          await commitStableChunk(
            snap ?? pendingPayload,
            chunkSelection(selection.trigger, selection.chunk),
            stableText,
            false,
          );
        }
      }
    } finally {
      rowState.chunkInFlight = false;
      rowState.chunkAbort = null;
      rowState.chunkQueueEnqueuedAt = 0;
    }
  }, [getCanonTrialRowTransState, paintMorsyChunkV2Row]);

  useEffect(() => {
    executeMorsyChunkV2TranslationRef.current = (p, o) => {
      void executeMorsyChunkV2Translation(p, o);
    };
  }, [executeMorsyChunkV2Translation]);

  const dispatchMorsyChunkV2StableGrow = useCallback((payload: CanonRowDualBufferPayload) => {
    if (!translationEnabledRef.current) return;
    if (!canonWsIsolationGateNow()) return;
    if (!isRecRef.current) return;

    const rowId = payload.utterance.utterance_id;
    if (morsyUsesChunkTranslationV2Experiment()) {
      return;
    }
    const st = getCanonTrialRowTransState(rowId);
    if (st.locked) return;

    const eng = canonWsIsolationEngineRef.current;
    const snap = eng?.getRowDualBuffer(rowId);
    const stable = (snap?.stableText ?? payload.stableText).trim();
    const pending = extractNewStableChunk(stable, st.committedSource).trim();
    if (!pending.length || stable.length < 3) return;

    st.lastPendingLang = payload.utterance.language;
    st.chunkPendingPayload = snap ?? payload;

    // Fast start — mirror clean MT: first stable finals translate immediately.
    if (!st.committedSource.trim()) {
      void executeMorsyChunkV2Translation(snap ?? payload, { mode: "stable", firstChunk: true });
      return;
    }

    const scheduleDebouncedChunk = () => {
      if (st.locked || !isRecRef.current) return;
      const freshSnap = eng?.getRowDualBuffer(rowId);
      const freshStable = (freshSnap?.stableText ?? stable).trim();
      if (!extractNewStableChunk(freshStable, st.committedSource).trim()) return;
      void executeMorsyChunkV2TranslationRef.current(freshSnap ?? payload, {
        mode: "stable",
        debounceFlush: true,
      });
    };

    if (st.chunkStableDebounceTimer !== null) clearTimeout(st.chunkStableDebounceTimer);
    if (st.chunkStableMaxWaitTimer === null) {
      st.chunkStableMaxWaitTimer = setTimeout(() => {
        st.chunkStableMaxWaitTimer = null;
        if (st.chunkStableDebounceTimer !== null) {
          clearTimeout(st.chunkStableDebounceTimer);
          st.chunkStableDebounceTimer = null;
        }
        scheduleDebouncedChunk();
      }, CANON_TRIAL_LIVE_MAX_WAIT_MS);
    }
    st.chunkStableDebounceTimer = setTimeout(() => {
      st.chunkStableDebounceTimer = null;
      if (st.chunkStableMaxWaitTimer !== null) {
        clearTimeout(st.chunkStableMaxWaitTimer);
        st.chunkStableMaxWaitTimer = null;
      }
      scheduleDebouncedChunk();
    }, CANON_TRIAL_LIVE_TRANSLATION_DEBOUNCE_MS);
  }, [clearCanonRowTranslation, executeMorsyChunkV2Translation, getCanonTrialRowTransState]);

  const dispatchMorsyChunkV2LivePreview = useCallback((_payload: CanonRowDualBufferPayload) => {
    // Chunk V2 is append-only on Soniox stable finals. NF live preview painted uncommitted
    // translation into the visible column, then livePreview_clear / commitStableChunk cleared
    // it — causing collapse to an earlier committed prefix (Bug 1).
  }, []);

  const dispatchMorsyChunkV2EndpointFlush = useCallback((payload: CanonRowDualBufferPayload) => {
    const rowId = payload.utterance.utterance_id;
    if (morsyUsesChunkTranslationV2Experiment()) {
      // Soniox native translation — paint from frozen utterance, skip external API.
      const nativeTx = applyChunkV2FinalGlossaryPostProcess(
        (payload.utterance.translationText ?? "").trim(),
        utteranceCommittedText(payload.utterance),
        payload.utterance.language ?? detectedLangRef.current,
      );
      if (nativeTx.length > 0) {
        paintCanonRowTranslationIfAllowed(rowId, nativeTx, { force: true });
      }
      // Never call clearCanonRowTranslation — the frozen-row paint already owns the bubble.
      return;
    }
    setTimeout(() => {
      const eng = canonWsIsolationEngineRef.current;
      const snap = eng?.getRowDualBuffer(rowId);
      void executeMorsyChunkV2TranslationRef.current(snap ?? payload, { mode: "endpoint" });
    }, INTERCALL_ENDPOINT_FINALIZE_GRACE_MS);
  }, [clearCanonRowTranslation, paintCanonRowTranslationIfAllowed]);

  const dispatchCanonTrialLiveGrow = useCallback((payload: CanonRowDualBufferPayload) => {
    if (!translationEnabledRef.current) return;
    if (!canonWsIsolationGateNow()) return;
    if (!isRecRef.current) return;

    const rowId = payload.utterance.utterance_id;
    const st = getCanonTrialRowTransState(rowId);
    if (st.locked) return;

    const morsyCleanMt = canonCleanStackLiveReconcile();
    const morsyCanonLivePath = morsyUrgentCanonLivePathNow() || morsyCleanMt;

    const eng = canonWsIsolationEngineRef.current;
    const snap = eng?.getRowDualBuffer(rowId);
    const visible = (snap?.visibleText ?? payload.visibleText).trim();
    if (visible.length < CANON_MIN_TRANSLATION_SOURCE_CHARS) return;

    const stableOnly = (snap?.stableText ?? payload.stableText).trim();

    const pair = langPairRef.current;
    const sonioxHint = payload.utterance.language ?? detectedLangRef.current;
    const passthroughSource =
      stableOnly.length >= CANON_MIN_TRANSLATION_SOURCE_CHARS
        ? stableOnly
        : visible;
    if (
      canonPathUsesThirdLanguagePassthrough() &&
      morsyCanonThirdLanguagePassthrough(passthroughSource, sonioxHint, pair)
    ) {
      paintCanonRowTranslationIfAllowed(rowId, passthroughSource);
      st.lastDispatchedSource = passthroughSource;
      st.lastPreviewWordsSent = countWords(passthroughSource);
      st.lastPreviewCharsSent = passthroughSource.length;
      st.earlyHintSent = true;
      st.lastPendingLang = payload.utterance.language;
      return;
    }

    // Chunk V2 / Clean MT parity: first stable finals on a new row translate immediately (no debounce).
    if (
      morsyCanonLivePath &&
      stableOnly.length >= CANON_MIN_TRANSLATION_SOURCE_CHARS &&
      !st.lastDispatchedSource.trim()
    ) {
      st.earlyHintSent = true;
      st.lastPreviewWordsSent = countWords(stableOnly);
      st.lastPreviewCharsSent = stableOnly.length;
      st.lastPendingLang = payload.utterance.language;
      void executeCanonTrialRowTranslation(snap ?? payload, {
        sourceText: stableOnly,
        isFinal: true,
      });
      return;
    }

    const existingTranslation = eng?.getRowTranslation(rowId).trim() ?? "";
    const resumeTargetLang = targetOppositeInPair(
      resolveSourceLangForCanon(stableOnly, sonioxHint, pair),
      pair,
    );
    const resumeBlankTranslation =
      morsyCanonLivePath &&
      stableOnly.length >= CANON_MIN_TRANSLATION_SOURCE_CHARS &&
      !existingTranslation.length;
    const resumeIncompleteLive =
      morsyCanonLivePath &&
      stableOnly.length >= 24 &&
      (canonTranslationProbablyIncomplete(stableOnly, existingTranslation) ||
        morsyCanonTranslationViolatesOppositeContract(
          stableOnly,
          existingTranslation,
          resumeTargetLang,
        ));

    const wordsNow = countWords(morsyCleanMt ? stableOnly : visible);
    const charsNow = morsyCleanMt ? stableOnly.length : visible.length;
    const grewByWords =
      !st.earlyHintSent ||
      wordsNow - st.lastPreviewWordsSent >= CANON_TRIAL_LIVE_PREVIEW_WORD_STEP;
    const grewByChars =
      !st.earlyHintSent ||
      charsNow - st.lastPreviewCharsSent >=
        (morsyCleanMt ? CANON_CLEAN_MT_LIVE_PREVIEW_CHAR_STEP : CANON_TRIAL_LIVE_PREVIEW_CHAR_STEP);
    const morsyCanonLive = false;
    const grewSinceLastDispatch =
      morsyCanonLive &&
      visible.length > st.lastDispatchedSource.trim().length + 12;
    if (!grewByWords && !grewByChars && !grewSinceLastDispatch && !resumeIncompleteLive && !resumeBlankTranslation) {
      if (st.earlyHintSent && wordsNow <= st.lastPreviewWordsSent) return;
      if (!st.earlyHintSent && wordsNow < CANON_TRIAL_LIVE_PREVIEW_WORD_STEP) return;
    }
    st.earlyHintSent = true;
    st.lastPreviewWordsSent = wordsNow;
    st.lastPreviewCharsSent = charsNow;
    st.lastPendingLang = payload.utterance.language;

    const scheduleCanonTrialLiveTranslation = () => {
      const freshSnap = eng?.getRowDualBuffer(rowId);
      const sourceText = morsyCleanMt
        ? (freshSnap?.stableText.trim() || stableOnly)
        : (freshSnap?.visibleText.trim() || visible);
      if (sourceText.length < CANON_MIN_TRANSLATION_SOURCE_CHARS) return;
      void executeCanonTrialRowTranslation(freshSnap ?? payload, {
        sourceText,
        isFinal: false,
      });
    };

    if (st.debounceTimer !== null) clearTimeout(st.debounceTimer);
    if (st.maxWaitTimer === null) {
      st.maxWaitTimer = setTimeout(() => {
        st.maxWaitTimer = null;
        if (st.debounceTimer !== null) {
          clearTimeout(st.debounceTimer);
          st.debounceTimer = null;
        }
        scheduleCanonTrialLiveTranslation();
      }, CANON_TRIAL_LIVE_MAX_WAIT_MS);
    }
    st.debounceTimer = setTimeout(() => {
      st.debounceTimer = null;
      if (st.maxWaitTimer !== null) {
        clearTimeout(st.maxWaitTimer);
        st.maxWaitTimer = null;
      }
      scheduleCanonTrialLiveTranslation();
    }, CANON_TRIAL_LIVE_TRANSLATION_DEBOUNCE_MS);
  }, [executeCanonTrialRowTranslation, getCanonTrialRowTransState]);

  const dispatchCanonTrialEndpointFlush = useCallback((payload: CanonRowDualBufferPayload) => {
    const rowId = payload.utterance.utterance_id;
    pauseCanonTrialLiveForFrozenPriority(rowId);
    const st = getCanonTrialRowTransState(rowId);
    st.endpointFinalInFlight = true;
    st.liveFetchGeneration += 1;
    st.liveAbort?.abort();
    st.liveAbort = null;
    st.pendingLiveSource = null;
    st.pendingLivePayload = null;
    if (st.debounceTimer !== null) {
      clearTimeout(st.debounceTimer);
      st.debounceTimer = null;
    }
    if (st.maxWaitTimer !== null) {
      clearTimeout(st.maxWaitTimer);
      st.maxWaitTimer = null;
    }
    setTimeout(() => {
      const eng = canonWsIsolationEngineRef.current;
      const snap = eng?.getRowDualBuffer(rowId);
      const visible = snap?.visibleText.trim() ?? payload.visibleText.trim();
      const stable = snap?.stableText.trim() ?? payload.stableText.trim();
      const sourceText = visible.length >= stable.length ? visible : stable;
      if (sourceText.length < CANON_MIN_TRANSLATION_SOURCE_CHARS) return;
      void executeCanonTrialRowTranslation(snap ?? payload, {
        sourceText,
        isFinal: true,
      });
    }, INTERCALL_ENDPOINT_FINALIZE_GRACE_MS);
  }, [executeCanonTrialRowTranslation, getCanonTrialRowTransState, pauseCanonTrialLiveForFrozenPriority]);

  useEffect(() => {
    dispatchCanonFrozenRowTranslationRef.current = (payload) => {
      dispatchCanonFrozenRowTranslation(payload);
    };
  }, [dispatchCanonFrozenRowTranslation]);

  useEffect(() => {
    scanMorsyCanonBlankFrozenTranslationsRef.current = scanMorsyCanonBlankFrozenTranslations;
  }, [scanMorsyCanonBlankFrozenTranslations]);

  useEffect(() => {
    dispatchCanonStableGrowRef.current = (payload) => {
      dispatchCanonStableGrow(payload);
    };
  }, [dispatchCanonStableGrow]);

  useEffect(() => {
    dispatchCanonVolatilePulseRef.current = (payload) => {
      dispatchCanonVolatilePulse(payload);
    };
  }, [dispatchCanonVolatilePulse]);

  useEffect(() => {
    dispatchCanonActiveRowTranslationFlushRef.current = (payload) => {
      dispatchCanonActiveRowTranslationFlush(payload);
    };
  }, [dispatchCanonActiveRowTranslationFlush]);

  useEffect(() => {
    dispatchCanonTrialLiveGrowRef.current = (payload) => {
      dispatchCanonTrialLiveGrow(payload);
    };
  }, [dispatchCanonTrialLiveGrow]);

  useEffect(() => {
    dispatchCanonTrialEndpointFlushRef.current = (payload) => {
      dispatchCanonTrialEndpointFlush(payload);
    };
  }, [dispatchCanonTrialEndpointFlush]);

  useEffect(() => {
    dispatchMorsyChunkV2StableGrowRef.current = (payload) => {
      dispatchMorsyChunkV2StableGrow(payload);
    };
  }, [dispatchMorsyChunkV2StableGrow]);

  useEffect(() => {
    dispatchMorsyChunkV2LivePreviewRef.current = (payload) => {
      dispatchMorsyChunkV2LivePreview(payload);
    };
  }, [dispatchMorsyChunkV2LivePreview]);

  useEffect(() => {
    dispatchMorsyChunkV2EndpointFlushRef.current = (payload) => {
      dispatchMorsyChunkV2EndpointFlush(payload);
    };
  }, [dispatchMorsyChunkV2EndpointFlush]);

  // ── stopTranslationInterval ────────────────────────────────────────────────
  const stopTranslationInterval = useCallback(() => {
  }, []);

  // ── createBubble ──────────────────────────────────────────────────────────
  // Builds a transcript row (+ optional stacked layout). Basic · Morsy Urgent: no Speaker ribbons.
  // Creates a fresh BubbleTransState for the new bubble so all translation
  // requests for previous bubbles are structurally isolated.
  const createBubble = useCallback((rawSpeaker: number | string | undefined): HTMLSpanElement => {
    const container = containerRef.current!;
    markWorkspaceSelectableRoot(container);
    markWorkspaceSelectableRoot(container.parentElement);
    const { label, slot } = normalizeSpeaker(rawSpeaker);
    const tagCls = slot > 0
      ? SPEAKER_COLORS[Math.min(slot - 1, SPEAKER_COLORS.length - 1)]
      : undefined;

    const row = document.createElement("div");
    row.className = CLS.row;
    const planLower = planTypeRef.current.trim();
    if (isBasicMorsyUrgentPlan(planLower) && readMorsySemanticLayoutPreferredStacked()) {
      row.className = CLS_ROW_SEMANTIC_STACK;
    }

    // ── LEFT COLUMN: original ────────────────────────────────────────────────
    const colOrig = document.createElement("div");
    colOrig.className = CLS.colOrig;

    // ── RIGHT COLUMN: translation ────────────────────────────────────────────
    const colTrans = document.createElement("div");
    colTrans.className = CLS.colTrans;

    if (label && tagCls && !isBasicMorsyUrgentPlan(planLower)) {
      const tagOrig = document.createElement("span");
      tagOrig.className   = tagCls;
      tagOrig.textContent = label;
      colOrig.appendChild(tagOrig);

      const tagTrans = document.createElement("span");
      tagTrans.className   = tagCls;
      tagTrans.textContent = label;
      colTrans.appendChild(tagTrans);
    }

    const origRow = document.createElement("div");
    origRow.className = CLS.textRow;

    const p = document.createElement("p");
    p.className = CLS.textFin;
    applyTextStyle(p);
    const finalCommitTarget = document.createElement("span");
    const nfSpan = document.createElement("span");
    nfSpan.className = CLS.nf;
    if (
      morsyUrgentAppendOnlyTranscriptDomPath({
        planTypeLower: planLower,
        segmentBehaviorMode: segmentBehaviorModeRef.current,
        transcriptSegIsolation:
          segmentBoundaryGuardsRef.current || morsyUrgentTranscriptSegmentGuardsRef.current,
      })
    ) {
      primeMorsyIsolatedCommittedTextNode(finalCommitTarget);
      if (committedOrigDomIntegrityTraceEnabled()) {
        emitCommittedOrigDomMutation({
          source: "createBubble/primeMorsyIsolatedCommittedTextNode",
          integrityMode: "prime_empty",
          span: finalCommitTarget,
          prevText: "",
          nextText: "",
          lockedCanonFull: "",
          visibleBoundaryUtf16: 0,
        });
      }
    }
    p.appendChild(finalCommitTarget);
    p.appendChild(nfSpan);
    if (trialHetznerMergedOriginalRenderEnabled()) {
      setupTrialHetznerMergedOriginalDom({
        paragraph: p,
        committedSpan: finalCommitTarget,
        nfSpan,
      });
    }
    origRow.appendChild(p);
    markWorkspaceSelectableText(p);
    markWorkspaceSelectableText(finalCommitTarget);
    markWorkspaceSelectableText(nfSpan);
    origRow.appendChild(createWorkspaceCopyButton(() => p.textContent ?? ""));
    colOrig.appendChild(origRow);

    const transRow = document.createElement("div");
    transRow.className = CLS.textRow;

    const transTextP = document.createElement("p");
    const translationOn = translationEnabledRef.current;
    transTextP.className   = translationOn ? CLS.transPend : CLS.transDisabled;

    let transStable: HTMLSpanElement | null = null;
    let transLive: HTMLSpanElement | null = null;

    const isolatedMorsyStableTail =
      morsyUrgentUsesStableTranslationTail(segmentBehaviorModeRef.current);

    if (translationOn && (experimentMorsyUrgentIntercallRef.current || isolatedMorsyStableTail)) {
      transTextP.textContent = "";
      transStable = document.createElement("span");
      transLive = document.createElement("span");
      transStable.className = `${CLS.transText} min-w-0`;
      transLive.className = `${CLS.transText} min-w-0 opacity-90`;
      transTextP.appendChild(transStable);
      transTextP.appendChild(transLive);
    } else {
      transTextP.textContent = translationOn
        ? ""
        : (translationUiModeRef.current === "hidden" ? "" : TRANSLATION_OFF_PLACEHOLDER);
    }
    applyTextStyle(transTextP);
    transRow.appendChild(transTextP);
    markWorkspaceSelectableText(transTextP);
    if (transStable) markWorkspaceSelectableText(transStable);
    if (transLive) markWorkspaceSelectableText(transLive);
    transRow.appendChild(createWorkspaceCopyButton(() => transTextP.textContent ?? ""));

    colTrans.appendChild(transRow);

    row.appendChild(colOrig);
    row.appendChild(colTrans);
    container.appendChild(row);

    // Fresh per-bubble translation state — replaces the previous bubble's state.
    // Old in-flight requests captured the OLD state object in their closure, so
    // they will always write to the old bubble's elements (or discard if already
    // shown a newer result).
    activeBubbleNFRef.current      = nfSpan;
    activeBubbleStateRef.current   = {
      segmentId: `seg-${++segmentSeqRef.current}`,
      isClosed: false,
      lastAppliedSeq: 0,
      transTextEl:  transTextP,
      transStableEl: transStable,
      transLiveEl: transLive,
      seq:          0,
      lastShownSeq:      0,
      lastShownLen:      0,
      finalizing:        false,
      translationLocked: false,
      streamCommittedSource: "",
      liveTranslationAbort:  null,
      lastLiveSource:        "",
      lastLiveSourceTs:      Date.now(),
      earlyHintSent:         false,
      lastPreviewWordsSent:  0,
      finalTokensSeen:       0,
      lastNfRawText:         "",
      lastConfirmedSource:   "",
      lastConfirmedSourceTranslated: "",
      lastRequestedLiveSource: "",
      lastRequestedLiveAtMs: 0,
      lastEmptyCellHintDispatchAtMs: 0,
      lastTruncationRetryHintAtMs: 0,
      pendingDisplayTranslation: "",
      hardFinalRequested: false,
      segmentSourceLang:     null,
      segmentTargetLang:     null,
      lockedCommittedFinalOriginal: "",
      morsyArabicAccumLastEnglishCollapsed: "",
      morsySemanticFreezePendingClauseCollapsed: "",
      morsySemanticFreezePendingSinceMs: 0,
      morsySemanticFreezePendingBaselineFinalTok: -1,
      lastRenderedNfPaint: "",
      lastNfTailSpeakerKey: undefined,
      morsyEnglishFreezePendingClauseCollapsed: "",
      morsyEnglishFreezePendingSinceMs: 0,
      morsyEnglishFreezePendingBaselineFinalTok: -1,
      morsyEnglishFreezeLastVCollapsed: "",
      morsyEnglishMonotoneTailCollapsed: "",
      visibleCommittedBoundary: 0,
      morsyCanonPromotionLockedLen: 0,
      morsyCanonPromotionQuietSinceMs: Date.now(),
      morsyCanonPromotionBacklogAnchorMs: null,
      morsySemanticCommittedHostEl: null,
      morsySemanticImmutableSpanEl: null,
      morsySemanticTentativeSpanEl: null,
      morsyVisibleNfThrottleTimer: null,
      morsyVisibleNfStagingPaint: "",
      morsyVisibleNfCommittedPaint: "",
      morsyUrgentNfPresentation: createMorsyUrgentNfPresentationScratch(Date.now()),
    };
    morsyCanonVisibleTraceLastLockedUtf16Ref.current = 0;
    const transcriptSegIsolation =
      segmentBoundaryGuardsRef.current || morsyUrgentTranscriptSegmentGuardsRef.current;
    if (activeBubbleStateRef.current && transcriptSegIsolation) {
      segmentStateByIdRef.current.set(activeBubbleStateRef.current.segmentId, activeBubbleStateRef.current);
    }
    if (committedOrigDomIntegrityTraceEnabled()) {
      emitCommittedOrigDomOrchestration({
        phase: "segment_bubble_created",
        source: "createBubble",
        segmentId: activeBubbleStateRef.current?.segmentId ?? null,
        detail: { canonAppendPath: morsyUrgentAppendOnlyTranscriptDomPath({
          planTypeLower: planLower,
          segmentBehaviorMode: segmentBehaviorModeRef.current,
          transcriptSegIsolation,
        }) },
      });
    }
    styleUpgradedRef.current       = false;
    liveBufferRef.current          = "";

    return finalCommitTarget;
  }, []);

  type SegmentCloseKind = "session_end" | "speaker_change";

  // ── softFinalize ──────────────────────────────────────────────────────────
  // Upgrades the active bubble style (grey/italic → bold) and dispatches a
  // final translation. isFinal=true bypasses the stabilization check.
  // Stops the polling interval FIRST so no in-flight poll requests can race
  // against the final fetch and overwrite the locked translation.
  const softFinalize = useCallback((closeKind: SegmentCloseKind = "session_end") => {
    cancelOpenAiLiveDebounce();
    if (committedOrigDomIntegrityTraceEnabled()) {
      emitCommittedOrigDomOrchestration({
        phase: "soft_finalize_entry",
        source: `softFinalize(${closeKind})`,
        segmentId: activeBubbleStateRef.current?.segmentId ?? null,
        lockedCanonUtf16Len: activeBubbleStateRef.current?.lockedCommittedFinalOriginal.length,
        visibleBoundaryUtf16: activeBubbleStateRef.current?.visibleCommittedBoundary ?? null,
      });
    }
    flushFinalTextRenderQueue();
    if (!activeBubbleRef.current) return;

    const bubbleStPre = activeBubbleStateRef.current;
    const skipDomReconcileWhenAlreadyCanon =
      isBasicMorsyUrgentPlan(planTypeRef.current.trim());

    if (
      bubbleStPre &&
      morsyEffectiveStrictOriginalFinalSeparation(
        planTypeRef.current.trim(),
        segmentBehaviorModeRef.current,
        experimentMorsyUrgentIntercallRef.current,
      ) &&
      activeBubbleRef.current
    ) {
      const committedEl = activeBubbleRef.current;
      const prevRecon = committedEl.textContent ?? "";
      const lockedRecon = bubbleStPre.lockedCommittedFinalOriginal;

      let reconciled = false;
      const skipReconcile = skipDomReconcileWhenAlreadyCanon && prevRecon === lockedRecon;
      if (!skipReconcile) {
        reconcileCommittedTextNodeFromLockedString(committedEl, lockedRecon);
        reconciled = true;
      }
      if (committedOrigDomIntegrityTraceEnabled()) {
        if (reconciled) {
          emitCommittedOrigDomMutation({
            source: "softFinalize/reconcileCommittedTextNodeFromLockedString",
            integrityMode: "reconcile_full_locked",
            span: committedEl,
            prevText: prevRecon,
            nextText: lockedRecon,
            lockedCanonFull: lockedRecon,
            visibleBoundaryUtf16: bubbleStPre.visibleCommittedBoundary,
          });
        }
        emitCommittedOrigDomOrchestration({
          phase: "soft_finalize_after_reconcile",
          source: `softFinalize(${closeKind})`,
          segmentId: bubbleStPre.segmentId,
          prevDomUtf16Len: prevRecon.length,
          nextDomUtf16Len: (committedEl.textContent ?? "").length,
          lockedCanonUtf16Len: lockedRecon.length,
          visibleBoundaryUtf16: bubbleStPre.visibleCommittedBoundary,
          shortened: (committedEl.textContent ?? "").length < prevRecon.length,
          detail: {
            reconcileRan: reconciled,
            skippedDomRealigned:
              skipDomReconcileWhenAlreadyCanon && prevRecon === lockedRecon,
          },
        });
      }
    }
    if (
      bubbleStPre &&
      morsyIsolatedSemanticPresentationEnabled({
        planTypeLower: planTypeRef.current.trim(),
        segmentBehaviorMode: segmentBehaviorModeRef.current,
      })
    ) {
      bubbleStPre.visibleCommittedBoundary = bubbleStPre.lockedCommittedFinalOriginal.length;
      bubbleStPre.morsyCanonPromotionBacklogAnchorMs = null;
      bubbleStPre.morsyCanonPromotionQuietSinceMs = Date.now();
      clearMorsyIsolatedSemanticUiTimers(bubbleStPre);
      bubbleStPre.morsyVisibleNfStagingPaint = "";
      bubbleStPre.morsyVisibleNfCommittedPaint = "";
    }

    // Stop polling AND mark as finalizing synchronously, before the async
    // dispatch below. This ensures any poll fetch already in-flight will be
    // rejected by the post-fetch `finalizing` guard when it returns.
    stopTranslationInterval();
    // Speaker change: keep finalizing false so in-flight live responses can still paint this row
    // before the closing final request returns (hardFinalRequested stays off until final succeeds).
    if (activeBubbleStateRef.current && closeKind !== "speaker_change") {
      activeBubbleStateRef.current.finalizing = true;
    }

    let finalText: string;
    // Final transcript + final translate source: committed finals only (`activeBubbleRef` is the
    // final span; NF is a sibling — not read or merged here; avoids NF/revision shrink on boundary).
    const bubbleSt = activeBubbleStateRef.current;
    if (
      bubbleSt &&
      morsyEffectiveStrictOriginalFinalSeparation(
        planTypeRef.current.trim(),
        segmentBehaviorModeRef.current,
        experimentMorsyUrgentIntercallRef.current,
      )
    ) {
      finalText = bubbleSt.lockedCommittedFinalOriginal.trim();
    } else {
      finalText = (activeBubbleRef.current?.textContent ?? "").trim();
    }

    if (activeBubbleNFRef.current) {
      activeBubbleNFRef.current.textContent = "";
      syncTrialHetznerMergedOriginalFromSpans(activeBubbleRef.current, activeBubbleNFRef.current);
    }

    // Original column: exact ASR mirror only — no phrase rewrites or “corrections” to similar wording.

    if (!styleUpgradedRef.current) {
      styleUpgradedRef.current = true;
      const p = activeBubbleRef.current.parentElement;
      if (p) p.className = CLS.textFin;
    }
    if (finalText.trim().length > 0) {
      liveBufferRef.current = finalText;
      const segId = activeBubbleStateRef.current?.segmentId;
      const map = adminSegmentRowIndexRef.current;
      let adminSnapshotLineIndex: number;
      if (segId && map.has(segId)) {
        adminSnapshotLineIndex = map.get(segId)!;
        transcriptBufRef.current[adminSnapshotLineIndex] = finalText;
        while (translationBufRef.current.length <= adminSnapshotLineIndex) {
          translationBufRef.current.push("");
        }
      } else {
        transcriptBufRef.current.push(finalText);
        translationBufRef.current.push("");
        adminSnapshotLineIndex = transcriptBufRef.current.length - 1;
        if (segId) map.set(segId, adminSnapshotLineIndex);
      }
      onAdminSnapshotBuffersUpdatedRef.current?.();
      // Final pass: on speaker_change, defer hardFinal until response so live in-flight is not dropped.
      dispatchTranslation(
        finalText,
        detectedLangRef.current,
        true,
        {
          lockOnFinal: true,
          suppressEarlyHardFinal: closeKind === "speaker_change",
          skipOpenAiLiveDebounce: true,
          adminSnapshotLineIndex,
        },
        segId,
      );
    }
  }, [dispatchTranslation, stopTranslationInterval, flushFinalTextRenderQueue, cancelOpenAiLiveDebounce]);

  // ── finalizeLiveBubble ────────────────────────────────────────────────────
  const finalizeLiveBubble = useCallback((closeKind: SegmentCloseKind = "session_end") => {
    if (!activeBubbleRef.current) return;
    softFinalize(closeKind);
  }, [softFinalize]);

  // Finalize and hard-close the active segment boundary so no later partial text
  // can continue writing into that finalized segment.
  const closeActiveSegmentBoundary = useCallback((closeKind: SegmentCloseKind = "session_end") => {
    traceTrialHetznerSegmentClose({
      segmentId: activeBubbleStateRef.current?.segmentId ?? null,
      reason: closeKind,
    });
    flushFinalTextRenderQueue();
    if (!activeBubbleRef.current) return;
    if (committedOrigDomIntegrityTraceEnabled()) {
      emitCommittedOrigDomOrchestration({
        phase: "close_active_segment_boundary",
        source: `closeActiveSegmentBoundary(${closeKind})`,
        segmentId: activeBubbleStateRef.current?.segmentId ?? null,
      });
    }
    recordSttSegmentClose(closeKind);
    finalizeLiveBubble(closeKind);
    activeBubbleStateRef.current?.liveTranslationAbort?.abort();
    const transcriptSegIsolationBoundary =
      segmentBoundaryGuardsRef.current || morsyUrgentTranscriptSegmentGuardsRef.current;
    if (activeBubbleStateRef.current && transcriptSegIsolationBoundary) {
      activeBubbleStateRef.current.isClosed = true;
    }
    if (experimentMorsyUrgentIntercallRef.current && activeBubbleStateRef.current?.segmentId) {
      intercallFinalizedSegmentIdsRef.current.push(activeBubbleStateRef.current.segmentId);
    }
    currentSpeakerRef.current = undefined;
    lastSpeakerSpeechTokenAtMsRef.current = 0;
    pendingSpeakerSwitchRef.current = null;
    if (committedOrigDomIntegrityTraceEnabled()) {
      emitCommittedOrigDomDetachPreNull("closeActiveSegmentBoundary/clear_refs", {
        committedSpan: activeBubbleRef.current,
        lockedCanonUtf16: activeBubbleStateRef.current?.lockedCommittedFinalOriginal ?? "",
        visibleBoundaryUtf16: activeBubbleStateRef.current?.visibleCommittedBoundary ?? null,
      });
    }
    activeBubbleRef.current   = null;
    activeBubbleNFRef.current = null;
    activeBubbleStateRef.current = null;
    styleUpgradedRef.current  = false;
  }, [finalizeLiveBubble, flushFinalTextRenderQueue]);

  const openProvisionalSpeakerRow = useCallback((pendingSid: string | number) => {
    const pending = pendingSpeakerSwitchRef.current;
    if (!pending || pending.provisionalOpened || !trialHetznerProvisionalRowExperimentEnabled()) {
      return;
    }
    pending.provisionalOpened = true;
    pending.previousBubbleRef = activeBubbleRef.current;
    pending.previousBubbleStateRef = activeBubbleStateRef.current;
    pending.previousNfRef = activeBubbleNFRef.current;
    pending.previousRowEl =
      (activeBubbleRef.current?.closest(`.${CLS.row}`) as HTMLDivElement | null) ?? null;
    pending.provisionalLockedAtOpen = 0;

    activeBubbleRef.current = createBubble(pendingSid);
    setHasTranscript(true);
    pending.provisionalSegmentId = activeBubbleStateRef.current?.segmentId ?? null;

    traceProvisionalOpen({
      pendingSpeakerId: String(pendingSid),
      previousSpeakerId:
        currentSpeakerRef.current !== undefined ? String(currentSpeakerRef.current) : null,
      previousSegmentId: pending.previousBubbleStateRef?.segmentId ?? null,
      provisionalSegmentId: pending.provisionalSegmentId,
    });
    traceSpeakerNewRowCreated({
      pendingSpeakerId: String(pendingSid),
      newSegmentId: pending.provisionalSegmentId ?? "",
    });
    domAuditSnapshot({
      moment: "provisional_open",
      speakerId: String(pendingSid),
      oldCommitted: pending.previousBubbleRef,
      oldNF: pending.previousNfRef,
      newCommitted: activeBubbleRef.current,
      newNF: activeBubbleNFRef.current,
    });
  }, [createBubble]);

  const commitProvisionalSpeakerRow = useCallback((
    confirm: PendingSpeakerSwitchProvisional,
    sid: string | number,
    nowMs: number,
    confirmReason: "streak" | "age",
  ) => {
    traceSpeakerConfirm({
      reason: confirmReason,
      streak: confirm.messageStreak,
      ageMs: nowMs - confirm.firstMs,
      bufferedChars: 0,
      bufferedTokens: 0,
    });
    traceTrialHetznerSpeakerConfirmed({
      segmentId: confirm.previousBubbleStateRef?.segmentId ?? null,
      speakerId: sid,
      flushedBufferedLen: 0,
    });

    const prevBubble = confirm.previousBubbleRef;
    const prevState = confirm.previousBubbleStateRef as BubbleTransState | null | undefined;
    const prevNf = confirm.previousNfRef;
    const provBubble = activeBubbleRef.current;
    const provState = activeBubbleStateRef.current;
    const provNf = activeBubbleNFRef.current;

    if (prevBubble && prevState) {
      activeBubbleRef.current = prevBubble;
      activeBubbleStateRef.current = prevState;
      activeBubbleNFRef.current = prevNf;
      liveBufferRef.current = prevState.lockedCommittedFinalOriginal.trim();

      traceTrialHetznerSegmentClose({
        segmentId: prevState.segmentId,
        reason: "speaker_change",
      });
      flushFinalTextRenderQueue();
      recordSttSegmentClose("speaker_change");
      finalizeLiveBubble("speaker_change");

      prevState.isClosed = true;
      prevState.liveTranslationAbort?.abort();
      if (experimentMorsyUrgentIntercallRef.current) {
        intercallFinalizedSegmentIdsRef.current.push(prevState.segmentId);
      }
    }

    activeBubbleRef.current = provBubble;
    activeBubbleStateRef.current = provState;
    activeBubbleNFRef.current = provNf;
    if (provState) {
      liveBufferRef.current = `${provState.lockedCommittedFinalOriginal.trimEnd()}${provState.lastNfRawText ?? ""}`.trim();
    }

    currentSpeakerRef.current = sid;
    lastSpeakerSpeechTokenAtMsRef.current = nowMs;
    traceProvisionalConfirm({
      provisionalSegmentId: confirm.provisionalSegmentId ?? provState?.segmentId ?? null,
      previousSegmentId: prevState?.segmentId ?? null,
      reason: confirmReason,
    });
    domAuditSnapshot({
      moment: "speaker_confirm",
      speakerId: String(sid),
      oldCommitted: prevBubble,
      oldNF: prevNf,
      newCommitted: provBubble,
      newNF: provNf,
    });
    domAuditEndTransition();
    pendingSpeakerSwitchRef.current = null;
  }, [finalizeLiveBubble, flushFinalTextRenderQueue]);

  const rollbackProvisionalSpeakerRow = useCallback((reason: string) => {
    const pending = pendingSpeakerSwitchRef.current;
    if (!pending?.provisionalOpened) return;

    const prevBubble = pending.previousBubbleRef;
    const prevState = pending.previousBubbleStateRef as BubbleTransState | null | undefined;
    const prevNf = pending.previousNfRef;
    const provState = activeBubbleStateRef.current;
    const provBubble = activeBubbleRef.current;
    const delta = (provState?.lockedCommittedFinalOriginal ?? "").slice(
      pending.provisionalLockedAtOpen ?? 0,
    );

    traceProvisionalRollback({
      provisionalSegmentId: pending.provisionalSegmentId ?? null,
      previousSegmentId: prevState?.segmentId ?? null,
      mergedChars: delta.length,
      reason,
    });
    domAuditSnapshot({
      moment: "provisional_rollback",
      speakerId: String(pending.sid),
      oldCommitted: prevBubble,
      oldNF: prevNf,
      newCommitted: provBubble,
      newNF: activeBubbleNFRef.current,
    });

    activeBubbleRef.current = prevBubble ?? null;
    activeBubbleStateRef.current = prevState ?? null;
    activeBubbleNFRef.current = prevNf ?? null;

    if (prevState && prevBubble && delta.length > 0) {
      prevState.lockedCommittedFinalOriginal += delta;
      paintMorsyUrgentCanonAppendCommittedOriginalsVisibleDom(
        prevBubble,
        prevState,
        Date.now(),
        canonImmediateCommittedAppend(planTypeRef.current),
      );
      syncTrialHetznerMergedOriginalFromSpans(prevBubble, prevNf);
    }

    const provRow = (provBubble?.closest(`.${CLS.row}`) as HTMLDivElement | null) ?? null;
    if (provRow?.parentElement) {
      provRow.parentElement.removeChild(provRow);
    }
    if (provState) {
      provState.isClosed = true;
      provState.liveTranslationAbort?.abort();
      segmentStateByIdRef.current.delete(provState.segmentId);
      adminSegmentRowIndexRef.current.delete(provState.segmentId);
    }

    liveBufferRef.current = prevState?.lockedCommittedFinalOriginal.trim() ?? "";
    traceSpeakerPendingAbandonedFlushOldRow({
      pendingSpeakerId: String(pending.sid),
      oldSegmentId: prevState?.segmentId ?? null,
      flushedChars: delta.length,
      reason,
    });
    pendingSpeakerSwitchRef.current = null;
    domAuditEndTransition();
  }, []);

  // ── doClear ────────────────────────────────────────────────────────────────
  // Wipes all transcript/translation DOM content and resets every per-bubble
  // ref. Used by the exported `clear` (manual Clear button) and by the
  // inactivity / max-session auto-stop for non-admin users.
  const doClear = useCallback(() => {
    canonWsIsolationRecordingRef.current = false;
    canonWsSnapshotFromEngineRef.current = false;
    canonWsIsolationEngineRef.current?.stopSoniox();

    cancelOpenAiLiveDebounce();
    flushFinalTextRenderQueue();
    stopTranslationInterval();
    if (transcriptScrollDiagEnabled()) {
      transcriptScrollDiagReset();
      transcriptScrollDiagInstallGlobalDumpHook();
    }
    activeBubbleStateRef.current?.liveTranslationAbort?.abort();
    if (committedOrigDomIntegrityTraceEnabled()) {
      emitCommittedOrigDomDetachPreNull("doClear/before_refs", {
        committedSpan: activeBubbleRef.current,
        lockedCanonUtf16: activeBubbleStateRef.current?.lockedCommittedFinalOriginal ?? "",
        visibleBoundaryUtf16: activeBubbleStateRef.current?.visibleCommittedBoundary ?? null,
      });
    }
    segmentStateByIdRef.current.clear();
    activeBubbleStateRef.current   = null;
    currentSpeakerRef.current      = undefined;
    lastSpeakerSpeechTokenAtMsRef.current = 0;
    pendingSpeakerSwitchRef.current = null;
    activeBubbleRef.current        = null;
    activeBubbleNFRef.current      = null;
    morsyCanonVisibleTraceLastLockedUtf16Ref.current = 0;
    styleUpgradedRef.current       = false;
    liveBufferRef.current          = "";
    finalCountRef.current          = 0;
    transcriptBufRef.current       = [];
    translationBufRef.current      = [];
    adminSegmentRowIndexRef.current.clear();
    clearCanonRowTranslationTimers();
    intercallFinalizedSegmentIdsRef.current = [];
    translationDiagRef.current = {
      callCount: 0,
      estimatedTokensTotal: 0,
      perSegmentCalls: new Map(),
      callTimestampsMs: [],
      lastInputMeta: null,
      redundantCalls: 0,
    };
    if (containerRef.current) {
      if (committedOrigDomIntegrityTraceEnabled()) {
        emitCommittedOrigDomContainerWipe("doClear/containerRef.clear");
      }
      if (
        canonWsIsolationEngineRef.current &&
        typeof canonWsIsolationEngineRef.current.resetDom === "function"
      ) {
        canonWsIsolationEngineRef.current.resetDom();
      } else {
        containerRef.current.innerHTML = "";
      }
    }
    setTailFollowPinnedUi(true);
    setHasTranscript(false);
    setTranslationServiceError(null);
    if (glossaryFlashTimerRef.current) {
      clearTimeout(glossaryFlashTimerRef.current);
      glossaryFlashTimerRef.current = null;
    }
    setGlossaryAppliedFlash(null);
    resetSpeakerMap();
  }, [stopTranslationInterval, flushFinalTextRenderQueue, cancelOpenAiLiveDebounce, clearCanonRowTranslationTimers]);

  const stop = useCallback(async (opts?: { gesture?: boolean }) => {
    cancelOpenAiLiveDebounce();
    flushFinalTextRenderQueue();
    if (!isRecRef.current) return;
    isRecRef.current = false;
    setIsRecording(false);

    // Cancel all pending timers before finalizing.
    if (inactivityTimerRef.current !== null) {
      clearTimeout(inactivityTimerRef.current);
      inactivityTimerRef.current = null;
    }
    if (maxSessionTimerRef.current !== null) {
      clearTimeout(maxSessionTimerRef.current);
      maxSessionTimerRef.current = null;
    }
    if (heartbeatIntervalRef.current !== null) {
      clearInterval(heartbeatIntervalRef.current);
      heartbeatIntervalRef.current = null;
    }
    stopTranslationInterval();
    finalizeLiveBubble();

    canonWsIsolationRecordingRef.current = false;
    sonioxSessionApiKeyRef.current = null;
    sonioxRtUrlRef.current = null;
    clearChunkV2GlossaryState();

    canonWsIsolationEngineRef.current?.stopSoniox();
    canonWsIsolationEngineRef.current?.setHooks({ onSpeechToken: undefined });

    activeBubbleStateRef.current?.liveTranslationAbort?.abort();
    const transcriptSegIsolationStop =
      segmentBoundaryGuardsRef.current || morsyUrgentTranscriptSegmentGuardsRef.current;
    if (activeBubbleStateRef.current && transcriptSegIsolationStop) {
      activeBubbleStateRef.current.isClosed = true;
    }
    currentSpeakerRef.current     = undefined;
    lastSpeakerSpeechTokenAtMsRef.current = 0;
    pendingSpeakerSwitchRef.current = null;
    if (committedOrigDomIntegrityTraceEnabled()) {
      emitCommittedOrigDomDetachPreNull("stopSession/before_refs", {
        committedSpan: activeBubbleRef.current,
        lockedCanonUtf16: activeBubbleStateRef.current?.lockedCommittedFinalOriginal ?? "",
        visibleBoundaryUtf16: activeBubbleStateRef.current?.visibleCommittedBoundary ?? null,
      });
    }
    activeBubbleRef.current       = null;
    activeBubbleNFRef.current     = null;
    activeBubbleStateRef.current  = null;  // drop all in-flight translation closures
    finalCountRef.current         = 0;
    morsyCanonVisibleTraceLastLockedUtf16Ref.current = 0;

    workletRef.current?.disconnect();
    workletRef.current = null;

    if (wsRef.current) {
      try { wsRef.current.send(new ArrayBuffer(0)); } catch (_) { /* eof */ }
      wsRef.current.close();
      wsRef.current = null;
    }
    pcmBacklogRef.current = [];

    // Admin only. Copy the text, then start the file download in this same
    // click, before the first await, so Stop does not wait on it.
    if (isAdminRef.current) {
      const snap =
        canonWsSnapshotFromEngineRef.current && canonWsIsolationEngineRef.current
          ? canonWsIsolationEngineRef.current.getWorkspaceSnapshotBuffers()
          : null;
      const transcriptLines = snap?.transcriptLines ?? [...transcriptBufRef.current];
      const translationLines = snap?.translationLines ?? [...translationBufRef.current];
      const count = Math.max(transcriptLines.length, translationLines.length);
      const lines: { original: string; translation: string }[] = [];
      for (let i = 0; i < count; i++) {
        lines.push({
          original: transcriptLines[i] ?? "",
          translation: translationLines[i] ?? "",
        });
      }
      stageAdminSessionTranscript({
        sessionId: sessionIdRef.current,
        langA: langPairRef.current.a,
        langB: langPairRef.current.b,
        lines,
      });
      if (opts?.gesture !== false) flushAdminSessionTranscriptDownload();
    }

    if (audioCtxRef.current) {
      await audioCtxRef.current.close();
      audioCtxRef.current = null;
    }

    streamsRef.current.forEach(s => s.getTracks().forEach(t => t.stop()));
    streamsRef.current = [];
    setMicLevel(0);

    if (sessionIdRef.current) {
      const wallSec = Math.floor((Date.now() - startTimeRef.current) / 1000);
      const pcmSec = Math.floor(audioPcmSecondsRef.current);
      const durationSeconds = Math.max(0, Math.min(pcmSec, wallSec));
      try {
        const sid = sessionIdRef.current;
        await fetch("/api/transcription/session/stop", {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...presenceFields(sid), durationSeconds }),
        });
        forgetSessionPresence(sid);
      } catch { /* session stop error — silenced (HIPAA) */ }
      sessionIdRef.current = null;
      setSessionId(null);
    }

    const diag = translationDiagRef.current;
    const nowMs = Date.now();
    const sessionMinutes = Math.max(1 / 60, (nowMs - startTimeRef.current) / 60_000);
    const callsPerMinute = diag.callCount / sessionMinutes;
    const avgTokensPerRequest =
      diag.callCount > 0 ? diag.estimatedTokensTotal / diag.callCount : 0;
    const tokensPerMinute = diag.estimatedTokensTotal / sessionMinutes;
    const estimatedHourlyCost =
      (diag.estimatedTokensTotal * (OPENAI_INPUT_COST_PER_TOKEN + OPENAI_OUTPUT_COST_PER_TOKEN)) *
      (60 / sessionMinutes);
    const perSegment = [...diag.perSegmentCalls.entries()]
      .map(([segmentId, calls]) => `${segmentId}:${calls}`)
      .join(",");
    console.info(
      "[translation_diagnostic_summary]",
      `calls_total=${diag.callCount}`,
      `calls_per_min=${callsPerMinute.toFixed(2)}`,
      `avg_tokens_per_request=${avgTokensPerRequest.toFixed(1)}`,
      `tokens_per_min=${tokensPerMinute.toFixed(1)}`,
      `estimated_tokens_total=${diag.estimatedTokensTotal}`,
      `redundant_calls=${diag.redundantCalls}`,
      `estimated_cost_per_hour_usd=${estimatedHourlyCost.toFixed(4)}`,
      `calls_per_segment=${perSegment || "none"}`,
    );
    logSttPipelineReportConsole();
    translationDiagRef.current = {
      callCount: 0,
      estimatedTokensTotal: 0,
      perSegmentCalls: new Map(),
      callTimestampsMs: [],
      lastInputMeta: null,
      redundantCalls: 0,
    };
    // Clear snapshot accumulators — session is over.
    transcriptBufRef.current  = [];
    translationBufRef.current = [];
    adminSegmentRowIndexRef.current.clear();

    // Clear columns for regular users when they manually stop a session.
    if (!isAdminRef.current) doClear();
    setTranslationServiceError(null);
    onRecordingStoppedRef.current?.();
  }, [
    finalizeLiveBubble,
    stopTranslationInterval,
    doClear,
    flushFinalTextRenderQueue,
    cancelOpenAiLiveDebounce,
  ]);

  useEffect(() => {
    dailyLimitShutdownRef.current = (msg: string) => {
      if (dailyLimitAutoStopRef.current) return;
      dailyLimitAutoStopRef.current = true;
      setError(msg);
      void stop({ gesture: false });
    };
  }, [stop]);

  /**
   * Lock segment translation direction once cumulative transcript evidence is stable enough.
   * Uses full {@link liveBufferRef} (final + NF, same as LIVE translate hint) — not only the
   * current WS frame — so EN↔Latin pairs do not freeze on a tiny early hypothesis.
   * Matches the spirit of {@link majoritySourceFromFirstWords}: wait until ~3 real words exist.
   */
  const tryLockSegmentDirectionFromTokens = useCallback((tokens: SonioxToken[]) => {
    const st = activeBubbleStateRef.current;
    if (!st || st.segmentSourceLang !== null) return;

    const evidenceText = collapseWs(liveBufferRef.current);
    if (countWords(evidenceText) < DIRECTION_LOCK_MIN_WORDS) return;
    if (evidenceText.length < DIRECTION_LOCK_MIN_CHARS) return;

    const first = tokens.find(
      t =>
        hasVisibleText(t.text) &&
        !isSonioxEndpointToken(t) &&
        t.language !== undefined &&
        t.language !== null &&
        String(t.language).trim() !== "",
    );
    if (!first?.language) return;
    const pair = langPairRef.current;
    const validated = validateLangByScript(first.language, evidenceText, pair);
    const snapped = snapSourceLanguageToPair(validated, first.language, evidenceText, pair);
    st.segmentSourceLang = snapped;
    st.segmentTargetLang = targetOppositeInPair(snapped, pair);
    if (liveDirectionTraceEnabled()) {
      liveDirectionTraceTryLock({
        seq: liveDirectionTraceNextSeq(),
        segmentId: st.segmentId,
        evidenceWords: countWords(evidenceText),
        evidenceChars: evidenceText.length,
        segmentSourceLang: snapped,
        segmentTargetLang: st.segmentTargetLang,
        firstTokenLang: String(first.language),
      });
    }
  }, []);

  // ── buildWs ───────────────────────────────────────────────────────────────
  // Soniox streaming: speaker boundaries use effectiveSpeakersForTokenBoundaries() to ignore
  // diarization flicker during fast bilingual turns (short A→B→A runs stay one segment).
  const buildWs = useCallback((apiKey: string): WebSocket => {
    const rtUrl = sonioxRtUrlRef.current;
    if (!rtUrl) {
      throw new Error("Live session endpoint is not available. Please stop and start again.");
    }
    // Soniox rejects a key in the start message from 15 January 2027.
    // https://docs.soniox.com/guides/authentication/migrate-websocket-authentication
    const ws = new WebSocket(rtUrl, ["soniox-api-key", apiKey]);

    ws.onopen = () => {
      const pair = langPairRef.current;
      const language_hints = buildSonioxLanguageHints(pair);
      const interpreterCtx = buildSonioxInterpreterContext(pair);
      const tuning = sonioxRealtimeSessionTuning(pair);
      ws.send(JSON.stringify({
        model:                          "stt-rt-v5",
        audio_format:                   "pcm_s16le",
        sample_rate:                    TARGET_RATE,
        num_channels:                   1,
        language_hints,
        language_hints_strict:          true,
        context:                        interpreterCtx,
        enable_language_identification: tuning.enableLanguageIdentification,
        enable_speaker_diarization:     true,
        enable_endpoint_detection:      true,
        max_endpoint_delay_ms:          tuning.maxEndpointDelayMs,
      }));
      const w = wsRef.current;
      if (w && w.readyState === WebSocket.OPEN) {
        for (const buf of pcmBacklogRef.current) w.send(buf);
        pcmBacklogRef.current = [];
      }
    };

    ws.onmessage = (evt: MessageEvent) => {
      if (!isRecRef.current) return;

      let msg: SonioxMessage;
      try { msg = JSON.parse(evt.data as string); } catch { return; }

      const errText =
        typeof msg.error_message === "string" && msg.error_message.trim()
          ? msg.error_message.trim()
          : typeof msg.error === "string" && msg.error.trim()
            ? msg.error.trim()
            : typeof msg.message === "string" && msg.message.trim()
              ? msg.message.trim()
              : null;
      if (errText || msg.error_type || msg.error_code != null || msg.code != null) {
        setError(sonioxWebSocketErrorForUser(msg));
        void stop({ gesture: false });
        return;
      }
      if (msg.finished) { void stop({ gesture: false }); return; }

      const tokens = msg.tokens ?? [];
      if (tokens.length === 0) return;

      transcriptWsTailHintRef.current = transcriptScrollerGluedBeforeGrowth(
        containerRef.current?.parentElement ?? null,
      );
      try {
      logSttDiagWsRaw(evt.data, tokens);

      const effSpk = effectiveSpeakersForTokenBoundaries(tokens);

      const sawSonioxEndpoint = tokens.some(t => t.is_final && isSonioxEndpointToken(t));
      const nowMs = Date.now();

      // Intercall: cancel pending semantic-endpoint final if new audio/context arrived (still growing).
      if (
        experimentMorsyUrgentIntercallRef.current &&
        intercallEndpointGraceTimerRef.current !== null &&
        !sawSonioxEndpoint
      ) {
        clearTimeout(intercallEndpointGraceTimerRef.current);
        intercallEndpointGraceTimerRef.current = null;
      }

      resetInactivityRef.current?.();

      // ── FINAL tokens (exclude Soniox &lt;end&gt; marker from transcript + counts) ──
      const finals    = tokens.filter(t => t.is_final && !isSonioxEndpointToken(t));
      const newFinals = finals.slice(finalCountRef.current);
      const newFinalSet = new Set(newFinals);
      const useMorsyUrgentSpeakerGate = segmentModeUsesStabilizedSonioxSpeakerPivot(
        segmentBehaviorModeRef.current,
      );
      const pendingSidAtStart = pendingSpeakerSwitchRef.current?.sid;
      let pendingSidSeenInMessage = false;
      let pendingSidCountedInMessage = false;
      let currentSpeakerSeenInMessage = false;
      const transcriptSegIsolationWs =
        segmentBoundaryGuardsRef.current || morsyUrgentTranscriptSegmentGuardsRef.current;
      const isolatedOrchWsBase = morsyIsolatedEnglishTranscriptOrchestrationEnabled({
        planTypeLower: planTypeRef.current,
        segmentBehaviorMode: segmentBehaviorModeRef.current,
      });
      /** Original-column isolated helpers gates (plan+morsy‑intercall‑experiment); labs do not mute this. */
      const isolatedOrchWs = isolatedOrchWsBase;
      const canonAppendWs = morsyUrgentAppendOnlyTranscriptDomPath({
        planTypeLower: planTypeRef.current.trim(),
        segmentBehaviorMode: segmentBehaviorModeRef.current,
        transcriptSegIsolation: transcriptSegIsolationWs,
      });
      const isolatedEnqueueCanonRoll =
        !canonAppendWs &&
        isolatedOrchWs &&
        transcriptSegIsolationWs &&
        morsyEffectiveStrictOriginalFinalSeparation(
          planTypeRef.current.trim(),
          segmentBehaviorModeRef.current,
          experimentMorsyUrgentIntercallRef.current,
        );
      /** Verbatim NF tactical bypass overlaps when legacy isolated NF path runs (non-Soniox-append-only). */
      const isolatedUrgentExperimentVerbatimNf = isolatedOrchWsBase;
      const morsySemanticIsoPresentationUx =
        useMorsyUrgentSpeakerGate &&
        morsyIsolatedSemanticPresentationEnabled({
          planTypeLower: planTypeRef.current.trim(),
          segmentBehaviorMode: segmentBehaviorModeRef.current,
        });
      const enqueueCanonRollBySeg = isolatedEnqueueCanonRoll ? new Map<string, string>() : null;
      const rollEnqueueForSegment = (segId: string, inc: string): string => {
        if (!enqueueCanonRollBySeg) return inc;
        let roll = enqueueCanonRollBySeg.get(segId);
        if (roll === undefined) {
          const st =
            segmentStateByIdRef.current.get(segId) ??
            (activeBubbleStateRef.current?.segmentId === segId ? activeBubbleStateRef.current : undefined);
          roll = st?.lockedCommittedFinalOriginal ?? "";
          enqueueCanonRollBySeg.set(segId, roll);
        }
        /** Verbatim deltas only: replay/suffix suppression was deleting committed context for isolated urgent experiment. */
        const d = inc;
        if (morsyIsolatedReconcileDiagEnabled()) {
          console.info("[morsy_isolated_reconcile]", {
            kind:               "final_enqueue",
            segmentId:          segId,
            canonRollLen:       roll.length,
            incomingLen:        inc.length,
            droppedReplay:      false,
            verbatimFinalInc:   true,
            outLen:             d.length,
            incomingPeek:       inc.length > 72 ? `${inc.slice(0, 72)}…` : inc,
          });
        }
        enqueueCanonRollBySeg.set(segId, roll + d);
        return d;
      };

      // Per-token forward pivot using stabilized speaker ids (avoids spurious rows on fast code-switch).
      for (let ti = 0; ti < tokens.length; ti++) {
        const t = tokens[ti]!;
        const sid = effSpk[ti];
        const tokenSuitable = !isSonioxEndpointToken(t) && hasVisibleText(t.text);
        let handledByPendingSwitchLogic = false;
        if (sid !== undefined) {
          if (
            activeBubbleRef.current &&
            tokenSuitable &&
            sameSpeaker(sid, currentSpeakerRef.current) &&
            !pendingSpeakerSwitchRef.current?.provisionalOpened
          ) {
            const lastTokenAt = lastSpeakerSpeechTokenAtMsRef.current;
            if (lastTokenAt > 0 && nowMs - lastTokenAt >= SAME_SPEAKER_PAUSE_SPLIT_MS) {
              // Same speaker resumed after a long silence: start a fresh segment.
              closeActiveSegmentBoundary("speaker_change");
              currentSpeakerRef.current = sid;
              activeBubbleRef.current = createBubble(sid);
              setHasTranscript(true);
            }
            lastSpeakerSpeechTokenAtMsRef.current = nowMs;
          }
          if (
            useMorsyUrgentSpeakerGate &&
            currentSpeakerRef.current !== undefined &&
            sameSpeaker(sid, currentSpeakerRef.current) &&
            tokenSuitable
          ) {
            currentSpeakerSeenInMessage = true;
          }
          if (!activeBubbleRef.current) {
            if (!useMorsyUrgentSpeakerGate || tokenSuitable) {
              currentSpeakerRef.current = sid;
              if (tokenSuitable) lastSpeakerSpeechTokenAtMsRef.current = nowMs;
              pendingSpeakerSwitchRef.current = null;
              activeBubbleRef.current = createBubble(sid);
              setHasTranscript(true);
            }
          } else if (!sameSpeaker(sid, currentSpeakerRef.current)) {
            if (useMorsyUrgentSpeakerGate) {
              if (tokenSuitable) {
                const provExp = trialHetznerProvisionalRowExperimentEnabled();
                let pending = pendingSpeakerSwitchRef.current;
                if (!pending || pending.sid !== sid) {
                  pendingSpeakerSwitchRef.current = {
                    sid,
                    messageStreak: 1,
                    firstMs: nowMs,
                    bufferedFinalText: "",
                  };
                  pending = pendingSpeakerSwitchRef.current;
                  pendingSidCountedInMessage = true;
                  domAuditBeginSpeakerTransition(String(sid));
                  traceSpeakerChangeDetected({
                    pendingSpeakerId: String(sid),
                    previousSpeakerId:
                      currentSpeakerRef.current !== undefined
                        ? String(currentSpeakerRef.current)
                        : undefined,
                    oldSegmentId: activeBubbleStateRef.current?.segmentId ?? null,
                    streak: 1,
                  });
                  if (provExp) {
                    openProvisionalSpeakerRow(sid);
                  }
                } else if (!pendingSidCountedInMessage) {
                  pending.messageStreak += 1;
                  pendingSidCountedInMessage = true;
                }
                if (pendingSpeakerSwitchRef.current?.sid === sid) {
                  pendingSidSeenInMessage = true;
                }
                const confirm = pendingSpeakerSwitchRef.current;
                const minStreak = morsySemanticIsoPresentationUx
                  ? MORSY_SEMANTIC_ISO_FAST_SWITCH_MIN_STREAK
                  : FAST_SWITCH_MIN_STREAK;
                const minAgeMs = morsySemanticIsoPresentationUx
                  ? MORSY_SEMANTIC_ISO_FAST_SWITCH_MIN_AGE_MS
                  : FAST_SWITCH_MIN_AGE_MS;
                const speakerConfirmed =
                  !!confirm &&
                  confirm.sid === sid &&
                  (
                    confirm.messageStreak >= minStreak ||
                    (
                      nowMs - confirm.firstMs >= minAgeMs &&
                      confirm.messageStreak >= 1
                    )
                  );
                if (provExp && confirm?.provisionalOpened) {
                  if (t.is_final && newFinalSet.has(t)) {
                    traceSpeakerPendingToken({
                      text: t.text ?? "",
                      isFinal: true,
                      blockedOnOldRow: false,
                    });
                    traceTrialHetznerSpeakerPending({
                      segmentId: confirm.provisionalSegmentId ?? activeBubbleStateRef.current?.segmentId ?? null,
                      pendingSpeakerId: sid,
                      streak: confirm.messageStreak,
                      bufferedLen: activeBubbleStateRef.current?.lockedCommittedFinalOriginal.length ?? 0,
                    });
                  } else if (tokenSuitable) {
                    traceSpeakerPendingToken({
                      text: t.text ?? "",
                      isFinal: false,
                      blockedOnOldRow: false,
                    });
                  }
                  if (speakerConfirmed) {
                    const confirmReason: "streak" | "age" =
                      confirm.messageStreak >= minStreak ? "streak" : "age";
                    commitProvisionalSpeakerRow(confirm, sid, nowMs, confirmReason);
                  }
                } else {
                  handledByPendingSwitchLogic = true;
                  if (t.is_final && newFinalSet.has(t)) {
                    const ps = pendingSpeakerSwitchRef.current;
                    if (ps && ps.sid === sid) {
                      ps.bufferedFinalText += t.text;
                      traceSpeakerPendingToken({
                        text: t.text ?? "",
                        isFinal: true,
                        blockedOnOldRow: true,
                      });
                      traceTrialHetznerSpeakerPending({
                        segmentId: activeBubbleStateRef.current?.segmentId ?? null,
                        pendingSpeakerId: sid,
                        streak: ps.messageStreak,
                        bufferedLen: ps.bufferedFinalText.length,
                      });
                    }
                  } else if (tokenSuitable) {
                    traceSpeakerPendingToken({
                      text: t.text ?? "",
                      isFinal: false,
                      blockedOnOldRow: true,
                    });
                  }
                  if (speakerConfirmed) {
                    const confirmReason: "streak" | "age" =
                      confirm!.messageStreak >= minStreak ? "streak" : "age";
                    traceSpeakerConfirm({
                      reason: confirmReason,
                      streak: confirm!.messageStreak,
                      ageMs: nowMs - confirm!.firstMs,
                      bufferedChars: confirm!.bufferedFinalText.length,
                      bufferedTokens: confirm!.bufferedFinalText.trim()
                        ? confirm!.bufferedFinalText.trim().split(/\s+/).length
                        : 0,
                    });
                    traceTrialHetznerSpeakerConfirmed({
                      segmentId: activeBubbleStateRef.current?.segmentId ?? null,
                      speakerId: sid,
                      flushedBufferedLen: confirm!.bufferedFinalText.length,
                    });
                    closeActiveSegmentBoundary("speaker_change");
                    currentSpeakerRef.current = sid;
                    lastSpeakerSpeechTokenAtMsRef.current = nowMs;
                    activeBubbleRef.current = createBubble(sid);
                    traceSpeakerNewRowCreated({
                      pendingSpeakerId: String(sid),
                      newSegmentId: activeBubbleStateRef.current?.segmentId ?? "",
                    });
                    setHasTranscript(true);
                    if (activeBubbleRef.current && confirm!.bufferedFinalText) {
                      const sidBuf = transcriptSegIsolationWs && activeBubbleStateRef.current?.segmentId;
                      let bufferedCanon = confirm!.bufferedFinalText;
                      if (sidBuf && isolatedEnqueueCanonRoll && bufferedCanon) {
                        bufferedCanon = rollEnqueueForSegment(sidBuf, bufferedCanon);
                      }
                      if (canonAppendWs && activeBubbleStateRef.current && bufferedCanon.length > 0) {
                        activeBubbleStateRef.current.lockedCommittedFinalOriginal += bufferedCanon;
                      } else if (bufferedCanon.length > 0) {
                        finalRenderQueueRef.current.push({
                          target: activeBubbleRef.current,
                          text: bufferedCanon,
                          ...(transcriptSegIsolationWs && activeBubbleStateRef.current
                            ? { segmentId: activeBubbleStateRef.current.segmentId }
                            : {}),
                        });
                        if (committedOrigDomIntegrityTraceEnabled()) {
                          emitCommittedOrigDomOrchestration({
                            phase: "queue_push",
                            source: "buildWs/speaker_confirm_bufferedCanon",
                            segmentId: activeBubbleStateRef.current?.segmentId ?? null,
                            queueLenAfter: finalRenderQueueRef.current.length,
                            detail: { pushedUtf16Len: bufferedCanon.length },
                          });
                        }
                      }
                    }
                    pendingSpeakerSwitchRef.current = null;
                  }
                }
              }
            } else {
              closeActiveSegmentBoundary("speaker_change");
              currentSpeakerRef.current = sid;
              if (tokenSuitable) lastSpeakerSpeechTokenAtMsRef.current = nowMs;
              activeBubbleRef.current = createBubble(sid);
              setHasTranscript(true);
            }
          } else if (useMorsyUrgentSpeakerGate) {
            if (!pendingSpeakerSwitchRef.current?.provisionalOpened) {
              pendingSpeakerSwitchRef.current = null;
            }
          }
        }
        if (!activeBubbleRef.current) continue;
        if (handledByPendingSwitchLogic) {
          if (t.is_final && newFinalSet.has(t)) {
            traceTrialHetznerFinalToken({
              segmentId: activeBubbleStateRef.current?.segmentId ?? null,
              text: t.text ?? "",
              speakerId: sid !== undefined ? String(sid) : undefined,
              blockedReason: "speaker_stabilization_pending",
              lockedLenAfter: activeBubbleStateRef.current?.lockedCommittedFinalOriginal.length,
            });
            const pBlock = pendingSpeakerSwitchRef.current;
            if (pBlock && trialHetznerDomAuditEnabled() && !pBlock.provisionalOpened) {
              domAuditSnapshot({
                moment: "first_new_speaker_final",
                speakerId: pBlock.sid,
                oldCommitted: activeBubbleRef.current,
                oldNF: activeBubbleNFRef.current,
                newCommitted: null,
                newNF: null,
              });
            }
          }
          continue;
        }
        if (isSonioxEndpointToken(t)) continue;
        if (t.is_final && newFinalSet.has(t)) {
          let appendBubble = activeBubbleRef.current;
          let appendState = activeBubbleStateRef.current;
          const pendingProv = pendingSpeakerSwitchRef.current;
          if (
            trialHetznerProvisionalRowExperimentEnabled() &&
            pendingProv?.provisionalOpened &&
            sid !== undefined &&
            sameSpeaker(sid, currentSpeakerRef.current)
          ) {
            appendBubble = pendingProv.previousBubbleRef ?? appendBubble;
            appendState =
              (pendingProv.previousBubbleStateRef as BubbleTransState | null | undefined) ??
              appendState;
          }
          if (!appendBubble || !appendState) continue;
          const sidTk = transcriptSegIsolationWs && appendState.segmentId;
          const piece = t.text ?? "";
          let pushCanon = piece;
          if (sidTk && isolatedEnqueueCanonRoll && piece) {
            pushCanon = rollEnqueueForSegment(sidTk, piece);
          }
          if (canonAppendWs && pushCanon.length > 0) {
            appendState.lockedCommittedFinalOriginal += pushCanon;
            traceTrialHetznerFinalToken({
              segmentId: appendState.segmentId,
              text: pushCanon,
              speakerId: sid !== undefined ? String(sid) : undefined,
              lockedLenAfter: appendState.lockedCommittedFinalOriginal.length,
            });
            if (
              trialHetznerProvisionalRowExperimentEnabled() &&
              pendingProv?.provisionalOpened &&
              appendBubble === pendingProv.previousBubbleRef
            ) {
              paintMorsyUrgentCanonAppendCommittedOriginalsVisibleDom(
                appendBubble,
                appendState,
                nowMs,
                canonImmediateCommittedAppend(planTypeRef.current),
              );
              syncTrialHetznerMergedOriginalFromSpans(appendBubble, pendingProv.previousNfRef);
            }
          } else if (pushCanon.length > 0) {
            finalRenderQueueRef.current.push({
              target: appendBubble,
              text: pushCanon,
              ...(transcriptSegIsolationWs ? { segmentId: appendState.segmentId } : {}),
            });
            if (committedOrigDomIntegrityTraceEnabled()) {
              emitCommittedOrigDomOrchestration({
                phase: "queue_push",
                source: "buildWs/per_token_final",
                segmentId: appendState.segmentId,
                queueLenAfter: finalRenderQueueRef.current.length,
                detail: { pushedUtf16Len: pushCanon.length },
              });
            }
          }
          appendState.finalTokensSeen += 1;
        }
      }
      if (useMorsyUrgentSpeakerGate) {
        if (pendingSidAtStart && !pendingSidSeenInMessage) {
          if (pendingSpeakerSwitchRef.current?.provisionalOpened) {
            rollbackProvisionalSpeakerRow("pending_sid_missing_this_frame");
          } else {
            pendingSpeakerSwitchRef.current = null;
          }
        }
        const pendingAfter = pendingSpeakerSwitchRef.current;
        const pendingFlushMax =
          morsySemanticIsoPresentationUx ? MORSY_SEMANTIC_ISO_PENDING_FLUSH_MAX_STREAK : 3;
        if (
          pendingAfter &&
          pendingAfter.provisionalOpened &&
          pendingAfter.messageStreak < pendingFlushMax &&
          currentSpeakerSeenInMessage &&
          activeBubbleRef.current
        ) {
          rollbackProvisionalSpeakerRow("current_speaker_seen_same_frame_streak_lt_max");
        } else if (
          pendingAfter &&
          !pendingAfter.provisionalOpened &&
          pendingAfter.messageStreak < pendingFlushMax &&
          currentSpeakerSeenInMessage &&
          activeBubbleRef.current
        ) {
          if (pendingAfter.bufferedFinalText) {
            const sidPend = transcriptSegIsolationWs && activeBubbleStateRef.current?.segmentId;
            let pendCanon = pendingAfter.bufferedFinalText;
            if (sidPend && isolatedEnqueueCanonRoll && pendCanon) {
              pendCanon = rollEnqueueForSegment(sidPend, pendCanon);
            }
            if (canonAppendWs && activeBubbleStateRef.current && pendCanon.length > 0) {
              activeBubbleStateRef.current.lockedCommittedFinalOriginal += pendCanon;
              traceSpeakerPendingAbandonedFlushOldRow({
                pendingSpeakerId: String(pendingAfter.sid),
                oldSegmentId: activeBubbleStateRef.current.segmentId,
                flushedChars: pendCanon.length,
                reason: "current_speaker_seen_same_frame_streak_lt_max",
              });
            } else if (pendCanon.length > 0) {
              finalRenderQueueRef.current.push({
                target: activeBubbleRef.current,
                text: pendCanon,
                ...(transcriptSegIsolationWs && activeBubbleStateRef.current
                  ? { segmentId: activeBubbleStateRef.current.segmentId }
                  : {}),
              });
              if (committedOrigDomIntegrityTraceEnabled()) {
                emitCommittedOrigDomOrchestration({
                  phase: "queue_push",
                  source: "buildWs/pending_speaker_flush",
                  segmentId: activeBubbleStateRef.current?.segmentId ?? null,
                  queueLenAfter: finalRenderQueueRef.current.length,
                  detail: { pushedUtf16Len: pendCanon.length },
                });
              }
            }
          }
          pendingSpeakerSwitchRef.current = null;
        }
      }

      if (
        !canonAppendWs &&
        isolatedOrchWs &&
        transcriptSegIsolationWs &&
        morsyEffectiveStrictOriginalFinalSeparation(
          planTypeRef.current.trim(),
          segmentBehaviorModeRef.current,
          experimentMorsyUrgentIntercallRef.current,
        ) &&
        activeBubbleRef.current
      ) {
        flushFinalTextRenderQueue();
      }

      // Detect language from ANY token in this message — final OR non-final.
      // Checking NF tokens too is critical: Soniox often reports language on the
      // first NF chunk, well before any final tokens arrive. Using only finals
      // meant we started translation before the language was known.
      const langToken = tokens.find(t => t.language && !isSonioxEndpointToken(t));
      if (langToken?.language) {
        const allTokenText  = tokens.filter(t => !isSonioxEndpointToken(t)).map(t => t.text).join("");
        const validatedLang = validateLangByScript(
          langToken.language,
          allTokenText,
          langPairRef.current,
        );
        const prevDetected = detectedLangRef.current;
        detectedLangRef.current = validatedLang;
        if (liveDirectionTraceEnabled() && prevDetected !== validatedLang) {
          liveDirectionTraceWsLang({
            seq: liveDirectionTraceNextSeq(),
            segmentId: activeBubbleStateRef.current?.segmentId ?? null,
            sonioxTokenLang: String(langToken.language),
            validatedLang,
            prevDetectedLangRef: prevDetected,
          });
        }
      }

      if (!canonAppendWs) {
        scheduleFinalTextRenderFlush();
      }

      finalCountRef.current = finals.length;

      let nfFullReplaceThisMsg = false;

      if (canonAppendWs) {
        const traceCanonNewFinalUtf16 = newFinals.reduce(
          (acc, t) => acc + (typeof t.text === "string" ? t.text.length : 0),
          0,
        );
        const stCanon = activeBubbleStateRef.current;
        const lockedCanon = stCanon?.lockedCommittedFinalOriginal ?? "";
        const pendingProvNf = pendingSpeakerSwitchRef.current;
        let nfTokens = tokens;
        let nfEffSpk = effSpk;
        if (
          trialHetznerProvisionalRowExperimentEnabled() &&
          pendingProvNf?.provisionalOpened
        ) {
          const pendSid = pendingProvNf.sid;
          const idxs: number[] = [];
          for (let ni = 0; ni < tokens.length; ni++) {
            const sp = effSpk[ni];
            if (sp !== undefined && sameSpeaker(sp, pendSid)) idxs.push(ni);
          }
          nfTokens = idxs.map((i) => tokens[i]!);
          nfEffSpk = idxs.map((i) => effSpk[i]!);
        }
        const { nfRaw, tailSpk } = morsyIsolatedVerbatimRawNfHypothesis({
          tokens: nfTokens,
          effSpk: nfEffSpk,
          isEndpointToken: isSonioxEndpointToken,
        });

        const nfElC = activeBubbleNFRef.current;

        if (nfElC && stCanon) {
          const nk = tailSpk !== undefined ? String(tailSpk) : "";
          const prevNk = stCanon.lastNfTailSpeakerKey;
          const speakerTailKeyChanged =
            prevNk !== undefined && prevNk !== nk;
          if (speakerTailKeyChanged) nfFullReplaceThisMsg = true;
          stCanon.lastNfTailSpeakerKey =
            tailSpk !== undefined ? nk : undefined;

          const prevNc = nfElC.textContent ?? "";
          const basicMorsyUrgentNfStable =
            isBasicMorsyUrgentPlan(planTypeRef.current.trim());

          if (nfRaw.length > 0) {
            const smoothed = morsyUrgentVolatileHypothesisDomPaint({
              nfRaw,
              nowMs,
              speakerTailKeyChanged,
              scratch: stCanon.morsyUrgentNfPresentation,
            });
            const tailEntityClass = classifyNfTailEntity(nfRaw);
            const { hull: nfPaintVisible, monotoneHoldSkippedShrink } = basicMorsyUrgentNfStable
              ? morsyUrgentNfMonotoneEntityHull({
                  nfRaw,
                  smoothed,
                  prevHullVisible: stCanon.lastRenderedNfPaint ?? "",
                  tailClass: tailEntityClass,
                  nowMs,
                  scratch: stCanon.morsyUrgentNfPresentation,
                  speakerTailKeyChanged,
                })
              : { hull: smoothed, monotoneHoldSkippedShrink: false };
            let domApply: "noop" | "append" | "delete_replace" | "full_replace" = "noop";
            if (basicMorsyUrgentNfStable) {
              const d = applyNfHypothesisMinimalDiff(nfElC, nfPaintVisible);
              domApply = d.kind === "noop" ? "noop" : d.kind;
              nfFullReplaceThisMsg ||= prevNc !== nfPaintVisible;
            } else {
              nfElC.textContent = nfPaintVisible;
              nfFullReplaceThisMsg ||= prevNc !== nfPaintVisible;
            }
            stCanon.lastNfRawText = nfRaw;
            stCanon.lastRenderedNfPaint = nfPaintVisible;
            if (nfEntityInstrumentationEnabled()) {
              emitNfEntityTrace({
                segmentId: stCanon.segmentId,
                nfRawUtf16Len: nfRaw.length,
                nfSmoothUtf16Len: smoothed.length,
                nfHullUtf16Len: nfPaintVisible.length,
                tailClass: tailEntityClass,
                monotoneHoldSkippedShrink,
                domApply:
                  basicMorsyUrgentNfStable ? domApply : "full_replace",
              });
            }
            const pNfAudit = pendingSpeakerSwitchRef.current;
            if (pNfAudit && trialHetznerDomAuditEnabled()) {
              if (pNfAudit.provisionalOpened) {
                domAuditSnapshot({
                  moment: "first_new_speaker_nonfinal",
                  speakerId: pNfAudit.sid,
                  oldCommitted: pNfAudit.previousBubbleRef,
                  oldNF: pNfAudit.previousNfRef,
                  newCommitted: activeBubbleRef.current,
                  newNF: nfElC,
                });
              } else {
                domAuditSnapshot({
                  moment: "first_new_speaker_nonfinal",
                  speakerId: pNfAudit.sid,
                  oldCommitted: activeBubbleRef.current,
                  oldNF: nfElC,
                  newCommitted: null,
                  newNF: null,
                });
              }
            }
          } else {
            resetMorsyUrgentNfPresentationScratch(stCanon.morsyUrgentNfPresentation);
            if (basicMorsyUrgentNfStable) {
              const d = applyNfHypothesisMinimalDiff(nfElC, "");
              nfFullReplaceThisMsg ||= d.kind === "full_replace" || prevNc.length > 0;
              if (nfEntityInstrumentationEnabled()) {
                emitNfEntityTrace({
                  segmentId: stCanon.segmentId,
                  nfRawUtf16Len: 0,
                  nfSmoothUtf16Len: 0,
                  nfHullUtf16Len: 0,
                  tailClass: "none",
                  monotoneHoldSkippedShrink: false,
                  domApply: d.kind === "noop" ? "noop" : d.kind,
                });
              }
            } else {
              nfElC.textContent = "";
              nfFullReplaceThisMsg ||= prevNc.length > 0;
            }
            stCanon.lastNfRawText = "";
            stCanon.lastRenderedNfPaint = "";
            stCanon.lastNfTailSpeakerKey = undefined;
          }
          clearMorsyIsolatedSemanticUiTimers(stCanon);
          stCanon.morsyVisibleNfStagingPaint = "";
          stCanon.morsyVisibleNfCommittedPaint = "";
          syncTrialHetznerMergedOriginalFromSpans(activeBubbleRef.current, nfElC);
        } else if (nfElC) {
          nfElC.textContent = "";
          syncTrialHetznerMergedOriginalFromSpans(activeBubbleRef.current, nfElC);
        }

        if (
          committedOrigDomIntegrityTraceEnabled() &&
          isBasicMorsyUrgentPlan(planTypeRef.current.trim())
        ) {
          const scrollElCanon = containerRef.current?.parentElement ?? null;
          emitMorsyUrgentNfReflowTrace({
            phase: "canon_append_ws_hypothesis_paint",
            perfMs: nowMs,
            segmentId: stCanon?.segmentId ?? null,
            nfRawUtf16Len: nfRaw.length,
            nfDomUtf16Len: nfElC?.textContent?.length ?? 0,
            nfFullReplaceDomThisMsg: nfFullReplaceThisMsg,
            ...(scrollElCanon
              ? transcriptScrollVerifyReadViewport(scrollElCanon)
              : { scrollNote: "no_scroll_parent" }),
          });
        }

        liveBufferRef.current = `${lockedCanon.trimEnd()}${nfRaw}`.trim();
        if (stCanon) {
          stCanon.lastConfirmedSource = lockedCanon.trim();
          if (liveBufferRef.current !== stCanon.lastLiveSource) {
            stCanon.lastLiveSource = liveBufferRef.current;
            stCanon.lastLiveSourceTs = Date.now();
          }
        }

        traceTrialHetznerWsFrame({
          segmentId: stCanon?.segmentId ?? null,
          newFinalCount: newFinals.length,
          nfRawLen: nfRaw.length,
          tokenCount: tokens.length,
        });
        traceTrialHetznerNfPaint({
          segmentId: stCanon?.segmentId ?? null,
          nfRawLen: nfRaw.length,
          domNfLen: nfElC?.textContent?.length ?? 0,
          speakerTailChanged: nfFullReplaceThisMsg,
        });

        const committedSpanCanon = activeBubbleRef.current;
        const stPromoCanon = activeBubbleStateRef.current;
        if (stPromoCanon && committedSpanCanon) {
          let semanticStabilizeLiveDispatched = false;
          const paintMeta = paintMorsyUrgentCanonAppendCommittedOriginalsVisibleDom(
            committedSpanCanon,
            stPromoCanon,
            nowMs,
            canonImmediateCommittedAppend(planTypeRef.current),
          );
          traceTrialHetznerCommittedPaint({
            segmentId: stPromoCanon.segmentId,
            lockedLen: lockedCanon.length,
            visibleBoundary: paintMeta.boundaryAfterUtf16,
            domCommittedLen: committedSpanCanon.textContent?.length ?? 0,
            promoteReason: paintMeta.promoteReason,
            idleNeedMs: paintMeta.idleNeedMsSuggested,
            msQuietSinceGrowth: paintMeta.msQuietSinceCanonGrowth,
            msBacklogLag: paintMeta.msBacklogLag,
            newFinalUtf16ThisMsg: traceCanonNewFinalUtf16,
          });
          traceSpeakerFirstVisiblePaint({
            segmentId: stPromoCanon.segmentId,
            domCommittedLen: committedSpanCanon.textContent?.length ?? 0,
            lockedLen: lockedCanon.length,
            flushedBufferedChars: 0, // filled from open switch inside trace
          });
          const pendingProvPaint = pendingSpeakerSwitchRef.current;
          if (
            pendingProvPaint?.provisionalOpened &&
            pendingProvPaint.provisionalSegmentId === stPromoCanon.segmentId &&
            !pendingProvPaint.provisionalFirstPaintEmitted
          ) {
            pendingProvPaint.provisionalFirstPaintEmitted = true;
            traceProvisionalFirstPaint({
              provisionalSegmentId: stPromoCanon.segmentId,
              domCommittedLen: committedSpanCanon.textContent?.length ?? 0,
              lockedLen: lockedCanon.length,
            });
            const pPaint = pendingSpeakerSwitchRef.current;
            domAuditSnapshot({
              moment: "provisional_first_paint",
              speakerId: pPaint?.sid ?? null,
              oldCommitted: pPaint?.previousBubbleRef,
              oldNF: pPaint?.previousNfRef,
              newCommitted: committedSpanCanon,
              newNF: activeBubbleNFRef.current,
            });
            if (traceCanonNewFinalUtf16 > 0) {
              domAuditSnapshot({
                moment: "first_new_speaker_final",
                speakerId: pPaint?.sid ?? null,
                oldCommitted: pPaint?.previousBubbleRef,
                oldNF: pPaint?.previousNfRef,
                newCommitted: committedSpanCanon,
                newNF: activeBubbleNFRef.current,
              });
            }
          }
          if (
            morsyIsolatedSemanticPresentationEnabled({
              planTypeLower: planTypeRef.current.trim(),
              segmentBehaviorMode: segmentBehaviorModeRef.current,
            }) &&
            (
              paintMeta.promoted ||
              (
                isBasicMorsyUrgentPlan(planTypeRef.current.trim()) &&
                traceCanonNewFinalUtf16 > 0
              )
            ) &&
            !stPromoCanon.translationLocked &&
            !stPromoCanon.finalizing &&
            !(segmentBoundaryGuardsRef.current && stPromoCanon.isClosed) &&
            !isProvisionalSpeakerRowPending(pendingSpeakerSwitchRef.current, stPromoCanon.segmentId)
          ) {
            const hintedCanon = collapseWs(
              `${stPromoCanon.lockedCommittedFinalOriginal.trimEnd()}${nfRaw}`,
            ).trim();
            const promotedWordsNowCanon = countWords(hintedCanon);
            if (
              hintedCanon.length >= 20 &&
              promotedWordsNowCanon >= EARLY_HINT_MIN_WORDS &&
              stPromoCanon.finalTokensSeen >= 2
            ) {
              morsyIntercallSandboxSemanticStabilizeLive(
                hintedCanon,
                promotedWordsNowCanon,
                stPromoCanon.segmentId,
                stPromoCanon.finalTokensSeen,
              );
              semanticStabilizeLiveDispatched = true;
            }
          }
          const lockedLenTrace = lockedCanon.length;
          const prevLockedTrace = morsyCanonVisibleTraceLastLockedUtf16Ref.current;
          const growthSinceLastTraceEmit = Math.max(0, lockedLenTrace - prevLockedTrace);
          morsyCanonVisibleTraceLastLockedUtf16Ref.current = lockedLenTrace;
          emitMorsyUrgentCanonVisibleTrace({
            segmentId: stPromoCanon.segmentId,
            wallMs: nowMs,
            lockedUtf16Len: lockedLenTrace,
            lockedGrowthUtf16SinceLastEmit: growthSinceLastTraceEmit,
            visibleBoundaryUtf16: paintMeta.boundaryAfterUtf16,
            stagingGapLockedUtf16: lockedLenTrace - paintMeta.boundaryAfterUtf16,
            newFinalPiecesInMsgCount: newFinals.length,
            newFinalPiecesUtf16InMsg: traceCanonNewFinalUtf16,
            nfRawUtf16Len: nfRaw.length,
            nfPaintVisibleUtf16Len: stPromoCanon.lastRenderedNfPaint.length,
            liveBufferUtf16Len: liveBufferRef.current.length,
            translationLastConfirmedUsesFullCanon: true,
            liveBufferFusesAuthorityPlusNf: true,
            promoted: paintMeta.promoted,
            promoteReason: paintMeta.promoteReason,
            idleNeedMsSuggested: paintMeta.idleNeedMsSuggested,
            msQuietSinceCanonGrowth: paintMeta.msQuietSinceCanonGrowth,
            msBacklogLag: paintMeta.msBacklogLag,
            tentativeTailUtf16BeforeStep: paintMeta.tentativeTailUtf16BeforeStep,
            steppedBoundaryUtf16BeforeMonotoneClamp: paintMeta.steppedBoundaryUtf16BeforeMonotoneClamp,
            boundaryBeforePaintUtf16: paintMeta.boundaryBeforeUtf16,
            semanticStabilizeLiveDispatched,
            sawSonioxEndpoint,
            stagedTailPeek: canonVisibleTraceStagingTailPeek(lockedCanon, paintMeta.boundaryAfterUtf16),
          });
        }
      } else {
      const strictOriginalSeparation =
        morsyEffectiveStrictOriginalFinalSeparation(
          planTypeRef.current.trim(),
          segmentBehaviorModeRef.current,
          experimentMorsyUrgentIntercallRef.current,
        );
      const omitPendingCommittedCanon =
        strictOriginalSeparation &&
        isolatedOrchWs &&
        transcriptSegIsolationWs;
      const pendingFinalBuf = omitPendingCommittedCanon ? "" : getBufferedFinalTextForActiveBubble();
      const bubbleTransStWs = activeBubbleStateRef.current;
      let committedLogical =
        strictOriginalSeparation && bubbleTransStWs
          ? bubbleTransStWs.lockedCommittedFinalOriginal + pendingFinalBuf
          : (activeBubbleRef.current?.textContent ?? "") + pendingFinalBuf;

      // ── NF (non-final) — tail hypothesis for stabilized tail speaker only (matches pivot ids)
      let tailSpk: string | undefined;
      for (let i = effSpk.length - 1; i >= 0; i--) {
        if (effSpk[i]) {
          tailSpk = effSpk[i];
          break;
        }
      }
      let nfText = "";
      if (tailSpk !== undefined) {
        for (let i = 0; i < tokens.length; i++) {
          const tkw = tokens[i]!;
          if (tkw.is_final || isSonioxEndpointToken(tkw)) continue;
          if (effSpk[i] !== tailSpk) continue;
          nfText += tkw.text;
        }
      } else {
        nfText = tokens.filter(t => !t.is_final && !isSonioxEndpointToken(t)).map(t => t.text).join("");
      }

      let nfPaint = "";
      if (isolatedUrgentExperimentVerbatimNf && nfText) {
        nfPaint = nfText;
      } else if (strictOriginalSeparation && nfText && isolatedOrchWs && bubbleTransStWs) {
        nfPaint = nfVisibleTailBeyondCommittedTokenAware(committedLogical, nfText);
      } else if (strictOriginalSeparation && nfText) {
        nfPaint = nfVisibleTailBeyondCommitted(committedLogical, nfText);
      }

      /* Strip NF paint that repeats canonical committed (semantic replay / whitespace-only delta). Isolated reconcile only. */
      if (
        !isolatedUrgentExperimentVerbatimNf &&
        isolatedOrchWs &&
        strictOriginalSeparation &&
        nfPaint &&
        bubbleTransStWs
      ) {
        const canonCw = collapseWs(committedLogical);
        const appendedCw = collapseWs(`${committedLogical}${nfPaint}`);
        const ntp = nfPaint.trimEnd();
        if (
          appendedCw === canonCw ||
          (ntp.length > 0 && committedLogical.endsWith(ntp))
        ) {
          if (morsyIsolatedReconcileDiagEnabled()) {
            console.info("[morsy_isolated_reconcile]", {
              kind:           "nf_strip_redundant_overlap",
              canonLen:       committedLogical.length,
              nfPaintPeek:    nfPaint.length > 96 ? `${nfPaint.slice(0, 96)}…` : nfPaint,
              appendedCwEq:   appendedCw === canonCw,
              suffixDedupHit: ntp.length > 0 && committedLogical.endsWith(ntp),
            });
          }
          nfPaint = "";
        }
      }

      const isolatedOrchEffective =
        isolatedOrchWs &&
        strictOriginalSeparation &&
        Boolean(bubbleTransStWs && activeBubbleRef.current);

      const nfEl = activeBubbleNFRef.current;
      let nfSpeakerChangeForceFull = false;
      const stSpeak = activeBubbleStateRef.current;
      if (isolatedOrchEffective && nfText && stSpeak) {
        const nk = tailSpk !== undefined ? String(tailSpk) : "";
        const prevNk = stSpeak.lastNfTailSpeakerKey;
        if (prevNk !== undefined && nk !== prevNk) nfSpeakerChangeForceFull = true;
        stSpeak.lastNfTailSpeakerKey = nk;
      }

      if (nfText) {
        const stNf = activeBubbleStateRef.current;
        if (nfEl && stNf) {
          if (strictOriginalSeparation && isolatedOrchEffective) {
            const semanticSkinIso = morsyIsolatedSemanticPresentationEnabled({
              planTypeLower: planTypeRef.current.trim(),
              segmentBehaviorMode: segmentBehaviorModeRef.current,
            });
            if (semanticSkinIso) {
              stNf.morsyVisibleNfStagingPaint = nfPaint;
              scheduleMorsySemanticIsolatedNfPaint(stNf, nfSpeakerChangeForceFull);
              stNf.lastNfRawText = nfText;
            } else {
              const prevRendered = stNf.lastRenderedNfPaint;
              const d = deltaNfDomMutation(prevRendered, nfPaint);
              const rewriteWeak =
                prevRendered.length > 0 &&
                nfPaint.length > 0 &&
                !nfPaint.startsWith(prevRendered) &&
                longestCommonUtf16PrefixLen(prevRendered, nfPaint) <
                  Math.max(8, Math.floor(Math.min(prevRendered.length, nfPaint.length) * 0.14));
              const npTrim = nfPaint.trim();
              const clauseReplayRisk =
                npTrim.length >= 10 &&
                committedLogical.includes(npTrim) &&
                !committedLogical.trimEnd().endsWith(npTrim);
              let forceFullReplace =
                nfSpeakerChangeForceFull || rewriteWeak || clauseReplayRisk || d.fullReplace;
              if (!forceFullReplace && d.appendToDom.length === 0 && nfPaint !== prevRendered) {
                forceFullReplace = true;
              }
              if (morsyIsolatedReconcileDiagEnabled()) {
                console.info("[morsy_isolated_reconcile]", {
                  kind:             "nf_delta",
                  canonLen:         committedLogical.length,
                  nfPaintPeek:      nfPaint.length > 96 ? `${nfPaint.slice(0, 96)}…` : nfPaint,
                  prevRenderedLen:  prevRendered.length,
                  deltaAppendLen:   d.appendToDom.length,
                  deltaFullReplace: d.fullReplace,
                  forceFullReplace,
                  clauseReplayRisk,
                });
              }
              if (forceFullReplace) {
                nfEl.textContent = nfPaint;
                nfFullReplaceThisMsg = true;
              } else {
                nfEl.textContent = (nfEl.textContent ?? "") + d.appendToDom;
              }
              stNf.lastRenderedNfPaint = nfPaint;
              stNf.lastNfRawText = nfText;
              if (nfSpeakerChangeForceFull) nfFullReplaceThisMsg = true;
            }
          } else if (strictOriginalSeparation) {
            const nfVis = nfPaint;
            const prevPaint = nfEl.textContent ?? "";
            nfFullReplaceThisMsg = prevPaint !== nfVis;
            nfEl.textContent = nfVis;
            stNf.lastNfRawText = nfText;
          } else if (nfText.startsWith(stNf.lastNfRawText)) {
            const suffix = nfText.slice(stNf.lastNfRawText.length);
            if (suffix) {
              nfEl.textContent = (nfEl.textContent ?? "") + suffix;
            }
            stNf.lastNfRawText = nfText;
          } else {
            // Revised hypothesis (not a strict extension of the last NF string).
            nfFullReplaceThisMsg = true;
            nfEl.textContent = nfText;
            stNf.lastNfRawText = nfText;
          }
        }
      } else if (nfEl) {
        const stNf = activeBubbleStateRef.current;
        nfEl.textContent = "";
        if (stNf) {
          stNf.lastNfRawText = "";
          if (isolatedOrchWs && strictOriginalSeparation) {
            stNf.lastRenderedNfPaint = "";
            stNf.lastNfTailSpeakerKey = undefined;
            if (
              morsyIsolatedSemanticPresentationEnabled({
                planTypeLower: planTypeRef.current.trim(),
                segmentBehaviorMode: segmentBehaviorModeRef.current,
              })
            ) {
              clearMorsyIsolatedSemanticUiTimers(stNf);
              stNf.morsyVisibleNfStagingPaint = "";
              stNf.morsyVisibleNfCommittedPaint = "";
            }
          }
        }
      }

      // ── Update live translation buffer ────────────────────────────────────
      const finalText = committedLogical;
      if (isolatedOrchEffective) {
        const rawJoin = `${finalText.trimEnd()}${nfPaint}`.trim();
        liveBufferRef.current = isBasicMorsyUrgentPlan(planTypeRef.current)
          ? rawJoin
          : collapseWs(rawJoin).trim();
      } else {
        liveBufferRef.current = mergeFinalWithNonFinalHypothesis(finalText.trim(), nfText).trim();
      }
      const confirmedSource = finalText.trim();
      if (activeBubbleStateRef.current) {
        activeBubbleStateRef.current.lastConfirmedSource = confirmedSource;
      }
      if (activeBubbleStateRef.current) {
        if (liveBufferRef.current !== activeBubbleStateRef.current.lastLiveSource) {
          activeBubbleStateRef.current.lastLiveSource = liveBufferRef.current;
          activeBubbleStateRef.current.lastLiveSourceTs = Date.now();
        }
      }

      const stVisSemantic = activeBubbleStateRef.current;
      const basicMorsyUrgent = isBasicMorsyUrgentPlan(planTypeRef.current.trim());
      if (
        stVisSemantic &&
        morsyIsolatedSemanticPresentationEnabled({
          planTypeLower: planTypeRef.current.trim(),
          segmentBehaviorMode: segmentBehaviorModeRef.current,
        })
      ) {
        if (basicMorsyUrgent) {
          const L = stVisSemantic.lockedCommittedFinalOriginal;
          stVisSemantic.visibleCommittedBoundary = L.length;
          stVisSemantic.morsyCanonPromotionLockedLen = L.length;
          stVisSemantic.morsyCanonPromotionQuietSinceMs = nowMs;
          stVisSemantic.morsyCanonPromotionBacklogAnchorMs = null;
        } else {
          const stepRes = stepVisibleCommittedBoundaryUtf16({
            locked: stVisSemantic.lockedCommittedFinalOriginal,
            boundaryUtf16: stVisSemantic.visibleCommittedBoundary,
            scratch: {
              lockedLenTracked: stVisSemantic.morsyCanonPromotionLockedLen,
              quietSinceMs: stVisSemantic.morsyCanonPromotionQuietSinceMs,
              backlogAnchorMs: stVisSemantic.morsyCanonPromotionBacklogAnchorMs,
            },
            nowMs,
          });
          stVisSemantic.visibleCommittedBoundary = stepRes.boundaryUtf16;
          stVisSemantic.morsyCanonPromotionLockedLen = stepRes.scratch.lockedLenTracked;
          stVisSemantic.morsyCanonPromotionQuietSinceMs = stepRes.scratch.quietSinceMs;
          stVisSemantic.morsyCanonPromotionBacklogAnchorMs = stepRes.scratch.backlogAnchorMs;
          if (
            stepRes.promoted &&
            !stVisSemantic.translationLocked &&
            !stVisSemantic.finalizing &&
            !(segmentBoundaryGuardsRef.current && stVisSemantic.isClosed)
          ) {
            const hinted = collapseWs(
              `${stVisSemantic.lockedCommittedFinalOriginal.trimEnd()}${stVisSemantic.morsyVisibleNfStagingPaint}`,
            ).trim();
            const promotedWordsNow = countWords(hinted);
            if (
              hinted.length >= 20 &&
              promotedWordsNow >= EARLY_HINT_MIN_WORDS &&
              stVisSemantic.finalTokensSeen >= 2
            ) {
              morsyIntercallSandboxSemanticStabilizeLive(
                hinted,
                promotedWordsNow,
                stVisSemantic.segmentId,
                stVisSemantic.finalTokensSeen,
              );
            }
          }
        }
      }
      }

      const joinedHypothesisFromTokens = tokens
        .filter(t => !isSonioxEndpointToken(t))
        .map(t => t.text)
        .join("");
      recordSttWsFrame({
        tokens,
        effSpk,
        joinedHypothesisFromTokens,
        detectedLangNow: detectedLangRef.current,
        liveBufferLen: liveBufferRef.current.length,
        nfFullReplace: nfFullReplaceThisMsg,
      });

      tryLockSegmentDirectionFromTokens(tokens);

      if (!canonAppendWs) {
        flushFinalTextRenderQueue();
      }

      // Word-step live preview (not every Soniox frame): steadier than full mirror.
      // Morsy isolated sandbox: optional semantic pacing layer replaces the 52ms / word-staircase path only.
      const st = activeBubbleStateRef.current;
      const hintSource = liveBufferRef.current.trim();
      const wordsNow = countWords(hintSource);
      if (
        st &&
        !st.translationLocked &&
        !st.finalizing &&
        !(segmentBoundaryGuardsRef.current && st.isClosed) &&
        !isProvisionalSpeakerRowPending(pendingSpeakerSwitchRef.current, st.segmentId) &&
        st.finalTokensSeen >= 2 &&
        hintSource.length >= 20 &&
        wordsNow >= EARLY_HINT_MIN_WORDS
      ) {
        if (morsyUsesSemanticStabilizedLivePreview(segmentBehaviorModeRef.current)) {
          morsyIntercallSandboxSemanticStabilizeLive(hintSource, wordsNow, st.segmentId, st.finalTokensSeen);
        } else if (!st.earlyHintSent || wordsNow - st.lastPreviewWordsSent >= LIVE_PREVIEW_WORD_STEP) {
          const lang = st.segmentSourceLang ?? detectedLangRef.current;
          scheduleDebouncedLiveTranslation(hintSource, lang, st.segmentId);
          st.earlyHintSent = true;
          st.lastPreviewWordsSent = wordsNow;
        }
      }

      // Soniox semantic endpoint: &lt;end&gt; triggers a full final translate pass (same bubble; speaker_id unchanged).
      if (sawSonioxEndpoint) {
        const semanticEndpointFinalizeForSegment = (stEnd: BubbleTransState, srcEnd: string): void => {
          if (!srcEnd || stEnd.translationLocked) return;
          if (isProvisionalSpeakerRowPending(pendingSpeakerSwitchRef.current, stEnd.segmentId)) return;
          const map = adminSegmentRowIndexRef.current;
          const seg = stEnd.segmentId;
          let adminSnapshotLineIndex: number | undefined;
          if (map.has(seg)) {
            const idx = map.get(seg)!;
            if (idx >= 0 && idx < transcriptBufRef.current.length) {
              transcriptBufRef.current[idx] = srcEnd;
              adminSnapshotLineIndex = idx;
            } else {
              map.delete(seg);
            }
          }
          if (adminSnapshotLineIndex === undefined) {
            transcriptBufRef.current.push(srcEnd);
            translationBufRef.current.push("");
            adminSnapshotLineIndex = transcriptBufRef.current.length - 1;
            map.set(seg, adminSnapshotLineIndex);
            onAdminSnapshotBuffersUpdatedRef.current?.();
          }
          dispatchTranslation(
            srcEnd,
            detectedLangRef.current,
            true,
            {
              lockOnFinal: false,
              suppressEarlyHardFinal: true,
              skipOpenAiLiveDebounce: true,
              adminSnapshotLineIndex,
            },
            stEnd.segmentId,
          );
        };

        const runSemanticEndpointFinalize = (): void => {
          const stEnd = activeBubbleStateRef.current;
          const srcEnd = liveBufferRef.current.trim();
          if (!stEnd || !srcEnd || stEnd.translationLocked) return;
          semanticEndpointFinalizeForSegment(stEnd, srcEnd);
        };

        if (experimentMorsyUrgentIntercallRef.current) {
          const stCap = activeBubbleStateRef.current;
          const segForGrace = stCap?.segmentId;
          const srcSnap = liveBufferRef.current.trim();
          if (segForGrace && stCap && srcSnap && !stCap.translationLocked) {
            if (intercallEndpointGraceTimerRef.current !== null) {
              clearTimeout(intercallEndpointGraceTimerRef.current);
            }
            intercallEndpointGraceTimerRef.current = setTimeout(() => {
              intercallEndpointGraceTimerRef.current = null;
              flushFinalTextRenderQueue();
              const stNow = activeBubbleStateRef.current;
              if (!stNow || stNow.segmentId !== segForGrace || stNow.translationLocked) return;
              const srcEnd = liveBufferRef.current.trim();
              if (!srcEnd) return;
              semanticEndpointFinalizeForSegment(stNow, srcEnd);
            }, INTERCALL_ENDPOINT_FINALIZE_GRACE_MS);
          }
        } else {
          runSemanticEndpointFinalize();
        }
      }

      if (sttClientDiagEnabled()) {
        const joined = tokens.filter(t => !isSonioxEndpointToken(t)).map(t => t.text).join("");
        if (/\d/.test(joined)) {
          const fin = activeBubbleRef.current;
          const st = activeBubbleStateRef.current;
          console.info("[stt_diag_ui_after]", {
            joinedTokensFromMsg: joined,
            finalsInMsg: tokens.filter(t => t.is_final && !isSonioxEndpointToken(t)).map(t => t.text).join(""),
            nfInMsg: tokens.filter(t => !t.is_final && !isSonioxEndpointToken(t)).map(t => t.text).join(""),
            dom_orig_paragraph: fin?.parentElement?.textContent?.trim() ?? "",
            dom_finalSpan: fin?.textContent?.trim() ?? "",
            dom_nfSpan: activeBubbleNFRef.current?.textContent?.trim() ?? "",
            liveBufferRef: liveBufferRef.current,
            renderQueueLength: finalRenderQueueRef.current.length,
            finalCountRef: finalCountRef.current,
            translationCell: st?.transTextEl?.textContent?.trim() ?? "",
          });
        }
      }
      } finally {
        transcriptWsTailHintRef.current = null;
      }
    };

    ws.onerror = () => { setError("WebSocket error"); void stop({ gesture: false }); };

    ws.onclose = (e) => {
      if (isRecRef.current && e.code !== 1000) {
        setError(`Connection closed (${e.code})`);
        void stop({ gesture: false });
      }
    };

    return ws;
  }, [
    stop,
    closeActiveSegmentBoundary,
    createBubble,
    openProvisionalSpeakerRow,
    commitProvisionalSpeakerRow,
    rollbackProvisionalSpeakerRow,
    finalizeLiveBubble,
    scrollPanel,
    scheduleFinalTextRenderFlush,
    getBufferedFinalTextForActiveBubble,
    flushFinalTextRenderQueue,
    tryLockSegmentDirectionFromTokens,
    scheduleDebouncedLiveTranslation,
    morsyIntercallSandboxSemanticStabilizeLive,
    scheduleMorsySemanticIsolatedNfPaint,
  ]);

  // ── start ─────────────────────────────────────────────────────────────────
  // Pass providedStream to skip getUserMedia (e.g. for tab audio captured via
  // getDisplayMedia in the UI layer). All audio processing is identical.
  const start = useCallback(async (deviceId: string, providedStream?: MediaStream) => {
    if (isAdminRef.current) flushAdminSessionTranscriptDownload();
    if (startInFlightRef.current) return;
    startInFlightRef.current = true;
    setStartBusy(true);
    dailyLimitAutoStopRef.current = false;
    let sessionStartPromise: ReturnType<typeof startSessionMut.mutateAsync> | undefined;
    try {
      setError(null);
      setTranslationServiceError(null);
      setAudioInfo("");
      currentSpeakerRef.current      = undefined;
      pendingSpeakerSwitchRef.current = null;
      activeBubbleRef.current        = null;
      activeBubbleNFRef.current      = null;
      activeBubbleStateRef.current   = null;
      styleUpgradedRef.current       = false;
      liveBufferRef.current          = "";
      finalCountRef.current          = 0;
      detectedLangRef.current        = stableSonioxBilingualOrder(langPairRef.current).a;
      resetSpeakerMap();
      pcmBacklogRef.current          = [];
      intercallFinalizedSegmentIdsRef.current = [];

      resetSttPipelineInstrumentationSession();
      resetTrialHetznerStreamTraceSession();
      resetTrialHetznerSpeakerTraceSession();
      resetTrialHetznerProvisionalRowSession();
      resetTrialHetznerDomAuditSession();
      liveBlankTraceSessionReset();
      liveDirectionTraceSessionReset();

      if (transcriptScrollDiagEnabled()) {
        transcriptScrollDiagReset();
        transcriptScrollDiagInstallGlobalDumpHook();
      }

      // Session must exist before minting an STT token (prevents token harvest without billing session).
      sessionStartPromise = startSessionMut.mutateAsync({
        data: {
          srcLang: langPairRef.current.a,
          tgtLang: langPairRef.current.b,
        },
      });
      const sessionRes = await sessionStartPromise;
      rememberSessionPresence(
        sessionRes.sessionId,
        (sessionRes as { presenceKey?: string }).presenceKey,
      );
      sessionIdRef.current = sessionRes.sessionId;
      setSessionId(sessionRes.sessionId);
      audioInputLabelRef.current = providedStream ? "Browser Tab Audio" : "Microphone";
      const tokenRes = await getTokenMut.mutateAsync({
        data: { sessionId: sessionRes.sessionId },
      });
      sonioxRtUrlRef.current = tokenRes.rtUrl?.trim() || null;
      if (!sonioxRtUrlRef.current) {
        throw new Error("Live session endpoint is not available. Please try again.");
      }
      transcriptBufRef.current  = [];
      translationBufRef.current = [];
      adminSegmentRowIndexRef.current.clear();
      startTimeRef.current = Date.now();
      audioPcmSecondsRef.current = 0;

      // ── Session heartbeat ─────────────────────────────────────────────────
      // Ping every 30 s so the server knows the session is still alive.
      // Without this, a page refresh leaves the session open and the next
      // Start press gets a false 409 until the 60 s stale window expires.
      const sendHeartbeat = () => {
        const sid = sessionIdRef.current;
        if (!sid) return;
        void fetch("/api/transcription/session/heartbeat", {
          method:      "POST",
          headers:     { "Content-Type": "application/json" },
          credentials: "include",
          body:        JSON.stringify({
            ...presenceFields(sid),
            audioSecondsProcessed: Math.floor(audioPcmSecondsRef.current),
            micLabel: audioInputLabelRef.current,
            tabTitle: tabTitleRefFromParent.current?.current ?? null,
          }),
        })
          .then(async (res) => {
            if (!res.ok) return;
            let payload: unknown;
            try {
              payload = await res.json();
            } catch {
              return;
            }
            if (!payload || typeof payload !== "object") return;
            const o = payload as {
              dailyLimitReached?: unknown;
              sessionEnded?: unknown;
              forcedEnd?: unknown;
            };
            if (o.dailyLimitReached === true && o.sessionEnded === true) {
              dailyLimitShutdownRef.current(DAILY_LIMIT_STOP_MESSAGE);
              return;
            }
            // Admin Terminate: server ended the row; stop locally so Start works again.
            if (o.sessionEnded === true || o.forcedEnd === true) {
              dailyLimitShutdownRef.current(
                "Something went wrong with your session. Please try starting again.",
              );
            }
          })
          .catch(() => { /* best-effort — ignore network errors */ });
      };
      const HEARTBEAT_MS = 10_000;
      heartbeatIntervalRef.current = setInterval(sendHeartbeat, HEARTBEAT_MS);
      sendHeartbeat();

      const AudioContextCtor =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const ctx = new AudioContextCtor();
      audioCtxRef.current = ctx;

      if (ctx.state === "suspended") await ctx.resume();

      setAudioInfo(`${ctx.sampleRate} Hz → ${TARGET_RATE} Hz`);

      await ctx.audioWorklet.addModule(`${import.meta.env.BASE_URL}pcm-processor.js`);

      // ── Audio source isolation ────────────────────────────────────────────
      // Tab Audio mode: providedStream is the tab-only MediaStream captured by
      //   getDisplayMedia() in the workspace UI. getUserMedia (microphone) is
      //   never called — the short-circuit `??` ensures that.
      // Mic mode: providedStream is undefined, so getUserMedia is called with
      //   the selected device ID and mic-optimised constraints.
      // These two paths are mutually exclusive by design.
      const stream = providedStream !== null && providedStream !== undefined
        ? providedStream
        : await navigator.mediaDevices.getUserMedia({
            audio: {
              deviceId: deviceId ? { exact: deviceId } : undefined,
              echoCancellation:  false,
              noiseSuppression:  false,
              autoGainControl:   false,
              channelCount:      1,
            },
          });
      streamsRef.current.push(stream);
      if (!providedStream) {
        const trackLabel = stream.getAudioTracks()[0]?.label?.trim();
        if (trackLabel) audioInputLabelRef.current = trackLabel;
      }

      const startWithCanonWsIsolation = canonWsIsolationGateNow();
      canonWsSnapshotFromEngineRef.current = startWithCanonWsIsolation;
      pcmBacklogRef.current = [];

      if (startWithCanonWsIsolation) {
        canonWsIsolationRecordingRef.current = true;
        const eng = canonWsIsolationEngineRef.current;
        if (!eng || !containerRef.current) {
          canonWsIsolationRecordingRef.current = false;
          canonWsSnapshotFromEngineRef.current = false;
          throw new Error("Transcript area is not ready — try Start again.");
        }
        wsRef.current = null;
        eng.setLayoutMode(canonIntercallLayoutStacked ? "stacked" : "side-by-side");
        eng.attachDomRoot(containerRef.current);
        markWorkspaceSelectableRoot(containerRef.current);
        markWorkspaceSelectableRoot(containerRef.current.parentElement);
        canonWsTailFollowLatchRef.current = true;
        morsyUrgentStickyTrueTailScrollDedupeFingerprintRef.current = "";
        queueMicrotask(() => scrollPanelFnRef.current?.(true));
        sonioxSessionApiKeyRef.current = tokenRes.apiKey;
        eng.setMorsyUrgentTuning(isBasicMorsyUrgentPlan(planTypeRef.current.trim()));
        eng.setMorsyCleanMtTuning(true);
        const chunkV2Enabled = morsyUsesChunkTranslationV2Experiment();
        eng.setChunkV2NativeTranslate(chunkV2Enabled);
        clearChunkV2GlossaryState();
        if (chunkV2Enabled) {
          await loadAndApplyChunkV2Glossary(
            langPairRef.current.a,
            langPairRef.current.b,
            tokenRes.apiKey,
          );
        }
        eng.startSoniox(tokenRes.apiKey, langPairRef.current, TARGET_RATE, tokenRes.rtUrl);
      } else {
        canonWsIsolationRecordingRef.current = false;
        sonioxSessionApiKeyRef.current = tokenRes.apiKey;
        const ws = buildWs(tokenRes.apiKey);
        wsRef.current = ws;
      }

      const audioSource = ctx.createMediaStreamSource(stream);
      const analyser    = ctx.createAnalyser();
      analyser.fftSize  = 256;
      audioSource.connect(analyser);

      const worklet = new AudioWorkletNode(ctx, "pcm-processor", {
        processorOptions: { targetRate: TARGET_RATE },
      });
      workletRef.current = worklet;
      analyser.connect(worklet);
      worklet.connect(ctx.destination);

      worklet.port.onmessage = (e) => {
        const raw = e.data as ArrayBuffer;
        if (canonWsIsolationRecordingRef.current && canonWsIsolationEngineRef.current) {
          canonWsIsolationEngineRef.current.sendPcm(raw);
        } else {
          const w = wsRef.current;
          if (w?.readyState === WebSocket.OPEN) {
            w.send(raw);
          } else {
            pcmBacklogRef.current.push(raw.slice(0));
            if (pcmBacklogRef.current.length > 200) {
              pcmBacklogRef.current.splice(0, pcmBacklogRef.current.length - 200);
            }
          }
        }
        const samples = new Int16Array(raw);
        audioPcmSecondsRef.current += samples.length / TARGET_RATE;
        const capRow = dailyCapRef?.current;
        if (
          capRow &&
          Number.isFinite(capRow.dailyLimitMinutes) &&
          capRow.dailyLimitMinutes > 0 &&
          capRow.dailyLimitMinutes < UNLIMITED_DAILY_CAP_MINUTES &&
          !dailyLimitAutoStopRef.current
        ) {
          const used = Number(capRow.minutesUsedToday);
          const pcmMin = audioPcmSecondsRef.current / 60;
          if (used + pcmMin + 1e-6 >= capRow.dailyLimitMinutes) {
            queueMicrotask(() => {
              dailyLimitShutdownRef.current(DAILY_LIMIT_STOP_MESSAGE);
            });
          }
        }
        let sum = 0;
        for (let i = 0; i < samples.length; i++) {
          const s = (samples[i] ?? 0) / 32768;
          sum += s * s;
        }
        setMicLevel(Math.min(100, Math.sqrt(sum / (samples.length || 1)) * 500));
      };

      setTailFollowPinnedUi(true);
      isRecRef.current = true;
      setIsRecording(true);

      // ── 5-minute inactivity auto-stop ────────────────────────────────────
      // Reset on Soniox speech tokens (buildWs onmessage + canonAppendWs onSpeechToken).
      const scheduleInactivity = () => {
        if (inactivityTimerRef.current !== null) clearTimeout(inactivityTimerRef.current);
        inactivityTimerRef.current = setTimeout(() => {
          inactivityTimerRef.current = null;
          setError("Session stopped due to inactivity.");
          void stop({ gesture: false });
          // Clear columns for regular users only on inactivity auto-stop.
          // Admin keeps their transcript until they manually press Clear.
          if (!isAdminRef.current) doClear();
        }, INACTIVITY_TIMEOUT_MS);
      };
      resetInactivityRef.current = scheduleInactivity;
      scheduleInactivity();

      canonWsIsolationEngineRef.current?.setHooks({
        onSpeechToken: canonWsIsolationRecordingRef.current
          ? () => {
              resetInactivityRef.current?.();
            }
          : undefined,
      });

      // ── 3-hour max session auto-stop ─────────────────────────────────────
      maxSessionTimerRef.current = setTimeout(() => {
        maxSessionTimerRef.current = null;
        setError("Session time limit reached (3 hours). Please start a new session.");
        void stop({ gesture: false });
        if (!isAdminRef.current) doClear();
      }, MAX_SESSION_MS);

    } catch (err: unknown) {
      let orphanSessionId: number | null = null;
      if (sessionStartPromise) {
        try {
          const sr = await sessionStartPromise;
          orphanSessionId = sr.sessionId;
        } catch {
          /* session start failed */
        }
      }

      const errCode = getTranscriptionTokenFailureCode(err);
      let msg =
        getApiErrorMessage(err) ??
        (err instanceof Error ? err.message : "Failed to start transcription");
      if (errCode === "TRANSCRIPTION_NOT_CONFIGURED" || errCode === "TRANSCRIPTION_UNAVAILABLE") {
        msg =
          getApiErrorMessage(err) ??
          "Live transcription is temporarily unavailable. Please try again later or contact support.";
      } else if (errCode === "FEEDBACK_REQUIRED") {
        msg = "Trial feedback is required before you can start another session.";
        if (typeof window !== "undefined") {
          window.dispatchEvent(new CustomEvent(TRIAL_FEEDBACK_REQUIRED_EVENT));
        }
      } else if (errCode === "DAILY_LIMIT_REACHED") {
        msg =
          getApiErrorMessage(err) ??
          "You have used all of your allowed minutes for today. Please try again tomorrow.";
      }
      // Error object intentionally not logged to console (HIPAA)
      setError(msg);
      canonWsIsolationRecordingRef.current = false;
      canonWsSnapshotFromEngineRef.current = false;
      canonWsIsolationEngineRef.current?.stopSoniox();
      canonWsIsolationEngineRef.current?.setHooks({ onSpeechToken: undefined });
      // If the session was created in the DB before the failure, close it
      // explicitly. stop() returns early when isRecRef is false, so this
      // ghost-session cleanup must happen here to prevent the next start()
      // from getting a stale open session. `orphanSessionId` covers parallel
      // token+session where the session won the race before the other failed.
      const ghostId = sessionIdRef.current ?? orphanSessionId;
      if (ghostId != null) {
        const wallSec = Math.floor((Date.now() - startTimeRef.current) / 1000);
        const pcmSec = Math.floor(audioPcmSecondsRef.current);
        const durationSeconds = Math.max(0, Math.min(pcmSec, wallSec));
        try {
          await fetch("/api/transcription/session/stop", {
            method: "POST",
            credentials: "include",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ ...presenceFields(ghostId), durationSeconds }),
          });
          forgetSessionPresence(ghostId);
        } catch { /* ignore — server will auto-close on next start */ }
        sessionIdRef.current = null;
        setSessionId(null);
      }
      void stop({ gesture: false });
    } finally {
      startInFlightRef.current = false;
      setStartBusy(false);
    }
  }, [getTokenMut, startSessionMut, buildWs, stop]);

  // ── setLangPair ────────────────────────────────────────────────────────────
  // Called by workspace whenever the user changes either language selector.
  // Per-segment target is resolved at dispatchTranslation time: if Soniox
  // detected language matches B → translate to A, otherwise → translate to B.
  const setLangPair = useCallback((a: string, b: string) => {
    const prev = langPairRef.current;
    langPairRef.current = { a, b };
    if (
      !isBasicMorsyUrgentPlan(planTypeRef.current) &&
      !planForcesChunkV2Soniox(planTypeRef.current)
    ) return;
    if (!isRecRef.current || !canonWsIsolationRecordingRef.current) return;
    if (prev.a === a && prev.b === b) return;
    const eng = canonWsIsolationEngineRef.current;
    const apiKey = sonioxSessionApiKeyRef.current;
    if (!eng || !apiKey) return;
    void (async () => {
      clearChunkV2GlossaryState();
      if (morsyUsesChunkTranslationV2Experiment()) {
        await loadAndApplyChunkV2Glossary(a, b, apiKey);
      }
      if (sonioxSessionApiKeyRef.current !== apiKey) return;
      if (!isRecRef.current || !canonWsIsolationRecordingRef.current) return;
      eng.restartSoniox(apiKey, { a, b }, TARGET_RATE, sonioxRtUrlRef.current ?? undefined);
    })();
  }, [clearChunkV2GlossaryState, loadAndApplyChunkV2Glossary]);

  // ── getSnapshot ────────────────────────────────────────────────────────────
  // Returns accumulated finalized transcript/translation for admin snapshots.
  // Parallel arrays are padded to equal length so each segment stays paired.
  const getSnapshot = useCallback((): {
    transcript: string;
    translation: string;
    transcriptLines: string[];
    translationLines: string[];
  } => {
    if (
      canonWsSnapshotFromEngineRef.current &&
      canonWsIsolationEngineRef.current
    ) {
      return canonWsIsolationEngineRef.current.getWorkspaceSnapshotBuffers();
    }
    const src = [...transcriptBufRef.current];
    const tgt = [...translationBufRef.current];
    const n = Math.max(src.length, tgt.length);
    while (src.length < n) src.push("");
    while (tgt.length < n) tgt.push("");
    return {
      transcript: src.join("\n"),
      translation: tgt.join("\n"),
      transcriptLines: src,
      translationLines: tgt,
    };
  }, []);

  /** Billable audio minutes in the current open session (PCM sent ÷ 60). Server `minutesUsedToday` excludes until stop. */
  const getApproxBillableMinutesThisSession = useCallback(
    () => audioPcmSecondsRef.current / 60,
    [],
  );

  return {
    isRecording,
    audioInfo,
    micLevel,
    error,
    translationServiceError,
    hasTranscript,
    sessionId,
    containerRef,
    tailFollowPinned: tailFollowPinnedUi,
    jumpTailFollow,
    start,
    stop,
    setLangPair,
    getSnapshot,
    getApproxBillableMinutesThisSession,
    clear: doClear,
    isStarting:
      startBusy || getTokenMut.isPending || startSessionMut.isPending,
    glossaryAppliedFlash,
    pureSttIsolationActive,
    canonIntercallLayoutStacked,
    setCanonIntercallLayoutStacked,
  };
}

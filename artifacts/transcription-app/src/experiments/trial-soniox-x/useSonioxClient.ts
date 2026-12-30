/**
 * Cloned from Soniox live demo, then wired to InterpreterAI temp keys / optional MediaStream:
 * https://github.com/soniox/soniox_examples/blob/master/apps/soniox-live-demo/react/src/hooks/useSonioxClient.tsx
 *
 * start() model / diarization / translation match the demo. Endpoint detection
 * is on, same as the official live demo and speech_to_text examples: a pause
 * finalizes original + translation together (`<end>`).
 * https://github.com/soniox/soniox_examples/tree/master/speech_to_text
 * `stream` and `audioConstraints` are official SDK fields used only for mic / tab audio.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import {
  SonioxClient,
  isActiveState,
  type ErrorStatus,
  type RecorderState,
  type Token,
  type TranslationConfig,
} from "@soniox/speech-to-text-web";
import type { SonioxStartContext } from "./stable-dialect-context";
import type { SonioxXRow } from "./rows-from-tokens";
import { LiveTranscript } from "./live-transcript";
import { liveConnectionIsStuck } from "./live-session-health";
import { StuckSpeech } from "./stuck-speech";
import { shouldCloseBubble } from "./polish-bubble";

/** A fresh stream uses one key, and a session may take 40 keys an hour. */
const STUCK_SPEECH_COOLDOWN_MS = 100_000;

interface UseSonioxClientOptions {
  apiKey: string | (() => Promise<string>);
  translationConfig?: TranslationConfig;
  languageHints?: string[];
  languageHintsStrict?: boolean;
  context?: SonioxStartContext;
  onStarted?: () => void;
  onFinished?: () => void;
  /** Fired when Soniox returns any speech token — used to reset the 5‑min inactivity timer. */
  onSpeechActivity?: () => void;
}

type TranscriptionError = {
  status: ErrorStatus;
  message: string;
  errorCode: number | undefined;
};

export type TrialSonioxXStartOptions = {
  stream?: MediaStream;
  audioConstraints?: MediaTrackConstraints;
  /** Prefetched temp key so start() does not wait on a second /token round-trip. */
  apiKey?: string;
};

// useTranscribe hook wraps Soniox speech-to-text-web SDK.
export default function useSonioxClient({
  apiKey,
  translationConfig,
  languageHints,
  languageHintsStrict,
  context,
  onStarted,
  onFinished,
  onSpeechActivity,
}: UseSonioxClientOptions) {
  const sonioxClient = useRef<SonioxClient | null>(null);
  const apiKeyRef = useRef(apiKey);
  const pendingStartKeyRef = useRef<string | null>(null);
  const onSpeechActivityRef = useRef(onSpeechActivity);
  apiKeyRef.current = apiKey;
  onSpeechActivityRef.current = onSpeechActivity;

  if (sonioxClient.current == null) {
    sonioxClient.current = new SonioxClient({
      apiKey: async () => {
        const pending = pendingStartKeyRef.current?.trim();
        if (pending) return pending;
        const key = apiKeyRef.current;
        return typeof key === "function" ? key() : key;
      },
      // One socket for the whole call. Keepalive holds it through silence so
      // Soniox does not drop the session and its memory of the dialogue.
      keepAlive: true,
      keepAliveInterval: 10_000,
    });
  }

  const [state, setState] = useState<RecorderState>("Init");
  const [finalRows, setFinalRows] = useState<SonioxXRow[]>([]);
  const [endCount, setEndCount] = useState(0);
  const [nonFinalTokens, setNonFinalTokens] = useState<Token[]>([]);
  const [error, setError] = useState<TranscriptionError | null>(null);
  const transcriptRef = useRef(new LiveTranscript());
  const lastFlushAtRef = useRef(0);
  /** Any message from Soniox, words or not. It answers about once a second even in silence. */
  const lastServerMessageAtRef = useRef(0);
  /** Audio chunks recorded since that message. */
  const chunksSinceMessageRef = useRef(0);
  const stateSinceRef = useRef(0);
  const stuckSpeechRef = useRef(new StuckSpeech());
  const lastStuckRestartRef = useRef(0);
  const showingRetryRef = useRef(false);
  /** Audio time of the last spoken word on this stream. */
  const lastWordMsRef = useRef(0);
  /** A new stream starts mid-sentence with no leading space. Add one per column. */
  const needsGapRef = useRef({ original: false, translation: false });
  const nonFinalRef = useRef<Token[]>([]);
  const flushRafRef = useRef<number | null>(null);
  /** When false, ignore trailing SDK partials after Stop so the UI stays wiped. */
  const acceptResultsRef = useRef(false);
  /** True after the user presses Stop, so a normal close is not reported as a drop. */
  const userStopRef = useRef(false);
  /** Last start() config, so a dropped socket can reopen on the same call. */
  const sessionArgsRef = useRef<Parameters<SonioxClient["start"]>[0] | null>(null);
  const reconnectingRef = useRef(false);
  const reconnectAttemptRef = useRef(0);
  const lastReopenAtRef = useRef(0);
  const retryTimerRef = useRef<number | null>(null);
  const [reconnecting, setReconnecting] = useState(false);

  const cancelTokenFlush = useCallback(() => {
    if (flushRafRef.current == null) return;
    cancelAnimationFrame(flushRafRef.current);
    flushRafRef.current = null;
  }, []);

  const flushTokensToState = useCallback(() => {
    flushRafRef.current = null;
    if (!acceptResultsRef.current) return;
    lastFlushAtRef.current = Date.now();
    setFinalRows(transcriptRef.current.rows());
    setEndCount(transcriptRef.current.endCount);
    setNonFinalTokens(nonFinalRef.current);
  }, []);

  const scheduleTokenFlush = useCallback(() => {
    if (!acceptResultsRef.current) return;
    // The browser never draws a frame for a hidden tab, so waiting for one
    // stopped the transcript until the user came back.
    if (document.hidden) {
      if (Date.now() - lastFlushAtRef.current < 500) return;
      cancelTokenFlush();
      flushTokensToState();
      return;
    }
    if (flushRafRef.current != null) return;
    flushRafRef.current = requestAnimationFrame(flushTokensToState);
  }, [cancelTokenFlush, flushTokensToState]);

  useEffect(() => {
    const onVisibility = () => {
      cancelTokenFlush();
      flushTokensToState();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, [cancelTokenFlush, flushTokensToState]);

  /** Count recorded audio, so "Soniox went quiet" is not confused with "we sent nothing". */
  const watchRecorder = useCallback((client: SonioxClient) => {
    lastServerMessageAtRef.current = Date.now();
    chunksSinceMessageRef.current = 0;
    client._mediaRecorder?.addEventListener("dataavailable", (event: BlobEvent) => {
      if (event.data.size > 0) chunksSinceMessageRef.current += 1;
    });
  }, []);

  const wipeTokens = useCallback(() => {
    cancelTokenFlush();
    transcriptRef.current = new LiveTranscript();
    stuckSpeechRef.current.reset();
    lastWordMsRef.current = 0;
    needsGapRef.current = { original: false, translation: false };
    nonFinalRef.current = [];
    setFinalRows([]);
    setEndCount(0);
    setNonFinalTokens([]);
  }, [cancelTokenFlush]);

  const clearReconnectTimer = useCallback(() => {
    if (retryTimerRef.current == null) return;
    window.clearTimeout(retryTimerRef.current);
    retryTimerRef.current = null;
  }, []);

  const reopenDroppedSocket = useCallback(() => {
    if (userStopRef.current || reconnectingRef.current) return;
    const args = sessionArgsRef.current;
    const client = sonioxClient.current;
    if (!args || !client) return;
    const stream = args.stream;
    if (stream && !stream.getAudioTracks().some((track) => track.readyState === "live")) return;

    const since = Date.now() - lastReopenAtRef.current;
    const gap = reconnectAttemptRef.current === 0
      ? 0
      : Math.min(30_000, 1000 * 2 ** Math.min(reconnectAttemptRef.current, 5));
    if (since < gap) {
      if (retryTimerRef.current == null) {
        retryTimerRef.current = window.setTimeout(() => {
          retryTimerRef.current = null;
          reopenDroppedSocket();
        }, gap - since);
      }
      return;
    }

    lastReopenAtRef.current = Date.now();
    reconnectAttemptRef.current += 1;
    reconnectingRef.current = true;
    setReconnecting(true);
    acceptResultsRef.current = true;
    needsGapRef.current = { original: true, translation: true };
    nonFinalRef.current = [];
    scheduleTokenFlush();
    // Drop the key from the first Start so the next socket gets a fresh one.
    pendingStartKeyRef.current = null;
    stuckSpeechRef.current.restart();
    // Audio time starts at zero again on a new stream.
    lastWordMsRef.current = 0;
    // The first tries are quick and usually work. After that, say so: a call that
    // looks live but writes nothing is worse than an honest message.
    showingRetryRef.current = reconnectAttemptRef.current >= 3;
    setError(
      showingRetryRef.current
        ? { status: "websocket_error", message: "Connection problem. Reconnecting, please keep this call open.", errorCode: undefined }
        : null,
    );

    try {
      if (isActiveState(client.state)) client.cancel();
      void client.start(args).then(() => {
        watchRecorder(client);
        reconnectingRef.current = false;
        setReconnecting(false);
        const attempt = reconnectAttemptRef.current;
        window.setTimeout(() => {
          const live = sonioxClient.current;
          if (!userStopRef.current && live && isActiveState(live.state) && reconnectAttemptRef.current === attempt) {
            reconnectAttemptRef.current = 0;
          }
        }, 20_000);
      }).catch(() => {
        reconnectingRef.current = false;
        if (userStopRef.current || !sessionArgsRef.current) {
          setReconnecting(false);
          return;
        }
        clearReconnectTimer();
        const delay = Math.min(30_000, 1000 * 2 ** Math.min(reconnectAttemptRef.current, 5));
        retryTimerRef.current = window.setTimeout(() => {
          retryTimerRef.current = null;
          reopenDroppedSocket();
        }, delay);
      });
    } catch {
      reconnectingRef.current = false;
      setReconnecting(false);
    }
  }, [clearReconnectTimer, scheduleTokenFlush, watchRecorder]);

  const startTranscription = useCallback(async (startOptions?: TrialSonioxXStartOptions) => {
    const client = sonioxClient.current;
    // A previous Stop can sit in Finishing forever if Soniox never sends
    // `finished` (the reconnect limit did this). start() then throws and
    // the button stays stuck. Drop that socket before opening the next one.
    if (client && isActiveState(client.state)) client.cancel();
    userStopRef.current = false;
    acceptResultsRef.current = true;
    reconnectAttemptRef.current = 0;
    clearReconnectTimer();
    wipeTokens();
    setError(null);
    pendingStartKeyRef.current = startOptions?.apiKey?.trim() || null;

    // First message we send contains configuration. Here we set if we set if we
    // are transcribing or translating. For translation we also set if it is
    // one-way or two-way.
    // Official examples turn endpoint detection on so a pause finalizes the
    // current original AND its translation before the next utterance starts.
    const startArgs: Parameters<SonioxClient["start"]>[0] = {
      model: "stt-rt-v6",
      enableLanguageIdentification: true,
      enableSpeakerDiarization: true,
      enableEndpointDetection: true,
      translation: translationConfig || undefined,
      ...(languageHints && languageHints.length > 0
        ? {
            languageHints,
            ...(typeof languageHintsStrict === "boolean" ? { languageHintsStrict } : {}),
          }
        : {}),
      ...(context ? { context } : {}),
      ...(startOptions?.stream ? { stream: startOptions.stream } : {}),
      ...(startOptions?.audioConstraints
        ? { audioConstraints: startOptions.audioConstraints }
        : {}),

      onFinished: () => {
        onFinished?.();
        // Soniox ended the socket. The call is still live, so open another one.
        if (!userStopRef.current) reopenDroppedSocket();
      },
      onStarted: onStarted,

      onError: (
        status: ErrorStatus,
        message: string,
        errorCode: number | undefined,
      ) => {
        // A blip on a live call reopens the socket. Stop is the only thing that ends it.
        if (!userStopRef.current && sessionArgsRef.current && status !== "get_user_media_failed") {
          reopenDroppedSocket();
          return;
        }
        setError({ status, message, errorCode });
      },

      onStateChange: ({ newState }) => {
        stateSinceRef.current = Date.now();
        setState(newState);
      },

      // When we receive some tokens back, sort them based on their status --
      // is it final or non-final token.
      onPartialResult(result) {
        lastServerMessageAtRef.current = Date.now();
        chunksSinceMessageRef.current = 0;
        // Stop already wiped the UI; ignore trailing finals from client.stop().
        if (!acceptResultsRef.current) return;

        // A control message has no tokens. Clearing the live hypothesis here
        // makes the current word disappear while the speaker is still talking.
        if (!Array.isArray(result.tokens)) return;
        if (showingRetryRef.current) {
          showingRetryRef.current = false;
          setError(null);
        }

        const newFinalTokens: Token[] = [];
        const newNonFinalTokens: Token[] = [];

        const gapDone = { original: false, translation: false };
        for (const received of result.tokens) {
          let token = received;
          const column = token.translation_status === "translation" ? "translation" : "original";
          if (needsGapRef.current[column] && !gapDone[column] && token.text && token.text !== "<end>") {
            gapDone[column] = true;
            if (token.is_final) needsGapRef.current[column] = false;
            if (!/^\s/u.test(token.text)) token = { ...token, text: ` ${token.text}` };
          }
          if (token.is_final) {
            newFinalTokens.push(token);
          } else {
            newNonFinalTokens.push(token);
          }
        }

        if (result.tokens.length > 0) {
          onSpeechActivityRef.current?.();
        }

        if (newFinalTokens.length > 0) {
          transcriptRef.current.push(newFinalTokens);
        }
        // Measured in audio time, so a slow network does not count as silence.
        for (const token of result.tokens) {
          if (token.translation_status === "translation" || !/[\p{L}\p{N}]/u.test(token.text) || token.text === "<end>") continue;
          lastWordMsRef.current = Math.max(lastWordMsRef.current, token.end_ms ?? result.total_audio_proc_ms);
        }
        if (translationConfig?.type === "two_way" && newNonFinalTokens.length === 0) {
          const quietMs = result.total_audio_proc_ms - lastWordMsRef.current;
          const newest = transcriptRef.current.rows().at(-1);
          if (shouldCloseBubble(newest, quietMs, translationConfig.language_a, translationConfig.language_b)) {
            transcriptRef.current.closeLastRow();
          }
        }
        const stuck = stuckSpeechRef.current.push(newFinalTokens, newNonFinalTokens, Date.now());
        nonFinalRef.current = stuckSpeechRef.current.hidesLive(newNonFinalTokens) ? [] : newNonFinalTokens;
        scheduleTokenFlush();
        if (stuck && Date.now() - lastStuckRestartRef.current >= STUCK_SPEECH_COOLDOWN_MS) {
          lastStuckRestartRef.current = Date.now();
          reopenDroppedSocket();
        }
      },
    };
    sessionArgsRef.current = startArgs;
    await sonioxClient.current?.start(startArgs);
    if (sonioxClient.current) watchRecorder(sonioxClient.current);
  }, [clearReconnectTimer, context, languageHints, languageHintsStrict, onFinished, onStarted, reopenDroppedSocket, scheduleTokenFlush, translationConfig, watchRecorder, wipeTokens]);

  const stopTranscription = useCallback((opts?: { preserveTokens?: boolean; immediate?: boolean }) => {
    // Match Chuck v2: wipe the transcript as soon as Stop is pressed — not on the
    // next Start. Reject any late SDK partials that arrive while stop() drains.
    // Admin inactivity / max-session auto-stop may preserveTokens so the transcript stays.
    acceptResultsRef.current = false;
    userStopRef.current = true;
    sessionArgsRef.current = null;
    reconnectingRef.current = false;
    setReconnecting(false);
    clearReconnectTimer();
    if (!opts?.preserveTokens) wipeTokens();
    const client = sonioxClient.current;
    // Manual Stop must not wait for Soniox `finished`. stop() sits in
    // FinishingProcessing, which still counts as recording, so the button
    // stays on Stop until the page is reloaded.
    if (opts?.immediate) {
      client?.cancel();
      return;
    }
    const ws = client?._websocket;
    const socketDead =
      ws == null || ws.readyState === WebSocket.CLOSING || ws.readyState === WebSocket.CLOSED;
    if (client && (client.state === "FinishingProcessing" || (isActiveState(client.state) && socketDead))) {
      client.cancel();
    } else {
      client?.stop();
    }
  }, [clearReconnectTimer, wipeTokens]);

  const clearTokens = useCallback(() => {
    acceptResultsRef.current = false;
    wipeTokens();
  }, [wipeTokens]);

  useEffect(() => {
    const watch = window.setInterval(() => {
      const client = sonioxClient.current;
      const ws = client?._websocket;
      if (!client || userStopRef.current || reconnectingRef.current) return;
      if (!sessionArgsRef.current) return;

      const stream = sessionArgsRef.current.stream;
      if (stream && !stream.getAudioTracks().some((track) => track.readyState === "live")) return;

      if (!isActiveState(client.state)) return;
      const now = Date.now();
      const socketClosed =
        ws != null && (ws.readyState === WebSocket.CLOSING || ws.readyState === WebSocket.CLOSED);
      // A connection can also die while it still looks open. Before this, only
      // Stop and Start brought the call back.
      const stuck = liveConnectionIsStuck({
        state: client.state,
        msInState: now - stateSinceRef.current,
        msSinceServerMessage: now - lastServerMessageAtRef.current,
        chunksSinceServerMessage: chunksSinceMessageRef.current,
      });
      if (socketClosed || stuck) reopenDroppedSocket();
    }, 2000);
    return () => {
      window.clearInterval(watch);
      clearReconnectTimer();
      cancelTokenFlush();
      sonioxClient.current?.cancel();
    };
  }, [cancelTokenFlush, clearReconnectTimer, reopenDroppedSocket]);

  return {
    startTranscription,
    stopTranscription,
    clearTokens,
    state,
    finalRows,
    endCount,
    nonFinalTokens,
    error,
    reconnecting,
  };
}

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
import {
  liveFinishingStuck,
  livePongMissing,
  liveRecorderStopped,
  liveSpeechStalled,
  isSonioxPong,
  SONIOX_PING_INTERVAL_MS,
} from "./live-session-health";
import { dropRepeatedAckFinals, stabilizeLiveTokens } from "./rows-from-tokens";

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
  /** Current tab/mic level, 0–100. Used only to notice a live call that stopped writing. */
  getInputLevel?: () => number;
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
  getInputLevel,
}: UseSonioxClientOptions) {
  const sonioxClient = useRef<SonioxClient | null>(null);
  const apiKeyRef = useRef(apiKey);
  const pendingStartKeyRef = useRef<string | null>(null);
  const onSpeechActivityRef = useRef(onSpeechActivity);
  const getInputLevelRef = useRef(getInputLevel);
  apiKeyRef.current = apiKey;
  onSpeechActivityRef.current = onSpeechActivity;
  getInputLevelRef.current = getInputLevel;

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
      keepAliveInterval: 5_000,
    });
  }

  const [state, setState] = useState<RecorderState>("Init");
  const [finalTokens, setFinalTokens] = useState<Token[]>([]);
  const [nonFinalTokens, setNonFinalTokens] = useState<Token[]>([]);
  const [error, setError] = useState<TranscriptionError | null>(null);
  const finalAccRef = useRef<Token[]>([]);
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
  const lastAliveAtRef = useRef(0);
  const lastFinalAtRef = useRef(0);
  const pingSentAtRef = useRef<number | null>(null);
  const pingIdRef = useRef(0);
  const finishingSinceRef = useRef<number | null>(null);
  const liveTextRef = useRef("");

  const cancelTokenFlush = useCallback(() => {
    if (flushRafRef.current == null) return;
    cancelAnimationFrame(flushRafRef.current);
    flushRafRef.current = null;
  }, []);

  const flushTokensToState = useCallback(() => {
    flushRafRef.current = null;
    if (!acceptResultsRef.current) return;
    setFinalTokens(finalAccRef.current);
    setNonFinalTokens(nonFinalRef.current);
  }, []);

  const scheduleTokenFlush = useCallback(() => {
    if (!acceptResultsRef.current) return;
    if (flushRafRef.current != null) return;
    flushRafRef.current = requestAnimationFrame(flushTokensToState);
  }, [flushTokensToState]);

  const wipeTokens = useCallback(() => {
    cancelTokenFlush();
    finalAccRef.current = [];
    nonFinalRef.current = [];
    setFinalTokens([]);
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
    pingSentAtRef.current = null;
    finishingSinceRef.current = null;
    lastAliveAtRef.current = Date.now();
    lastFinalAtRef.current = Date.now();
    liveTextRef.current = "";
    nonFinalRef.current = [];
    scheduleTokenFlush();
    // Drop the key from the first Start so the next socket gets a fresh one.
    pendingStartKeyRef.current = null;
    setError(null);

    try {
      if (isActiveState(client.state)) client.cancel();
      void client.start(args).then(() => {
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
  }, [clearReconnectTimer, scheduleTokenFlush]);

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
    pingSentAtRef.current = null;
    finishingSinceRef.current = null;
    lastAliveAtRef.current = Date.now();
    lastFinalAtRef.current = Date.now();
    liveTextRef.current = "";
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
        setState(newState);
        finishingSinceRef.current = newState === "FinishingProcessing" ? Date.now() : null;
      },

      // When we receive some tokens back, sort them based on their status --
      // is it final or non-final token.
      onPartialResult(result) {
        // Stop already wiped the UI; ignore trailing finals from client.stop().
        if (!acceptResultsRef.current) return;

        // A pong has no tokens. It only proves the socket is still alive.
        // https://docs.soniox.com/stt/rt/connection-keepalive
        if (isSonioxPong(result)) {
          lastAliveAtRef.current = Date.now();
          pingSentAtRef.current = null;
          return;
        }

        // A control message has no tokens. Clearing the live hypothesis here
        // makes the current word disappear while the speaker is still talking.
        // Soniox docs: only a transcription response replaces non-final tokens.
        if (!Array.isArray(result.tokens)) return;
        lastAliveAtRef.current = Date.now();
        pingSentAtRef.current = null;

        const newFinalTokens: Token[] = [];
        const newNonFinalTokens: Token[] = [];

        for (const token of result.tokens) {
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
          const before = finalAccRef.current.length;
          finalAccRef.current = dropRepeatedAckFinals(finalAccRef.current.concat(newFinalTokens));
          // A dropped Yes loop is not new speech. Only a kept final means the call is still writing.
          if (finalAccRef.current.length > before) lastFinalAtRef.current = Date.now();
        }
        // Replace the live hypothesis every transcription response, including
        // an empty token list. Holding an old partial is what leaves a word stuck.
        // If the same unfinished words come back with a flipped speaker or
        // language tag, keep the earlier tags so the line and color stay put.
        nonFinalRef.current = stabilizeLiveTokens(nonFinalRef.current, newNonFinalTokens);
        liveTextRef.current = nonFinalRef.current
          .filter((token) => token.text && token.text !== "<end>" && token.translation_status !== "translation")
          .map((token) => token.text)
          .join("");
        scheduleTokenFlush();
      },
    };
    sessionArgsRef.current = startArgs;
    await sonioxClient.current?.start(startArgs);
  }, [clearReconnectTimer, context, languageHints, languageHintsStrict, onFinished, onStarted, reopenDroppedSocket, scheduleTokenFlush, translationConfig, wipeTokens]);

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

      const socketDead =
        ws == null || ws.readyState === WebSocket.CLOSING || ws.readyState === WebSocket.CLOSED;
      if (isActiveState(client.state) && socketDead) {
        // The call is still going. Reopen the socket instead of ending the session.
        reopenDroppedSocket();
        return;
      }

      if (liveFinishingStuck(client.state, finishingSinceRef.current, Date.now(), userStopRef.current)) {
        // MediaRecorder pause/stop makes the SDK finish the stream. If `finished`
        // never arrives, the meter can keep moving while nothing new is written.
        reopenDroppedSocket();
        return;
      }

      if (liveRecorderStopped(client.state, client._mediaRecorder?.state)) {
        reopenDroppedSocket();
        return;
      }

      if (client.state !== "Running" || !ws || ws.readyState !== WebSocket.OPEN) return;

      const now = Date.now();
      if (livePongMissing({ now, pingSentAt: pingSentAtRef.current, lastAliveAt: lastAliveAtRef.current })) {
        // Soniox docs: a missing pong means the connection is lost, even if the
        // socket still looks open.
        reopenDroppedSocket();
        return;
      }

      if (pingSentAtRef.current == null && now - lastAliveAtRef.current >= SONIOX_PING_INTERVAL_MS) {
        pingIdRef.current += 1;
        try {
          ws.send(JSON.stringify({ type: "ping", id: pingIdRef.current }));
          pingSentAtRef.current = now;
        } catch {
          reopenDroppedSocket();
          return;
        }
      }

      const meterLevel = getInputLevelRef.current?.() ?? 0;
      if (liveSpeechStalled({
        meterLevel,
        now,
        lastFinalAt: lastFinalAtRef.current,
        liveText: liveTextRef.current,
      })) {
        reopenDroppedSocket();
      }
    }, 1000);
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
    finalTokens,
    nonFinalTokens,
    error,
    reconnecting,
  };
}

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

  const startTranscription = useCallback(async (startOptions?: TrialSonioxXStartOptions) => {
    const client = sonioxClient.current;
    // A previous Stop can sit in Finishing forever if Soniox never sends
    // `finished` (the reconnect limit did this). start() then throws and
    // the button stays stuck. Drop that socket before opening the next one.
    if (client && isActiveState(client.state)) client.cancel();
    userStopRef.current = false;
    acceptResultsRef.current = true;
    wipeTokens();
    setError(null);
    pendingStartKeyRef.current = startOptions?.apiKey?.trim() || null;

    // First message we send contains configuration. Here we set if we set if we
    // are transcribing or translating. For translation we also set if it is
    // one-way or two-way.
    // Official examples turn endpoint detection on so a pause finalizes the
    // current original AND its translation before the next utterance starts.
    await sonioxClient.current?.start({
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

      onFinished: onFinished,
      onStarted: onStarted,

      onError: (
        status: ErrorStatus,
        message: string,
        errorCode: number | undefined,
      ) => {
        setError({ status, message, errorCode });
      },

      onStateChange: ({ newState }) => {
        setState(newState);
      },

      // When we receive some tokens back, sort them based on their status --
      // is it final or non-final token.
      onPartialResult(result) {
        // Stop already wiped the UI; ignore trailing finals from client.stop().
        if (!acceptResultsRef.current) return;

        const newFinalTokens: Token[] = [];
        const newNonFinalTokens: Token[] = [];

        for (const token of result.tokens ?? []) {
          if (token.is_final) {
            newFinalTokens.push(token);
          } else {
            newNonFinalTokens.push(token);
          }
        }

        if ((result.tokens ?? []).length > 0) {
          onSpeechActivityRef.current?.();
        }

        if (newFinalTokens.length > 0) {
          finalAccRef.current = finalAccRef.current.concat(newFinalTokens);
        }
        nonFinalRef.current = newNonFinalTokens;
        scheduleTokenFlush();
      },
    });
  }, [context, languageHints, languageHintsStrict, onFinished, onStarted, scheduleTokenFlush, translationConfig, wipeTokens]);

  const stopTranscription = useCallback((opts?: { preserveTokens?: boolean; immediate?: boolean }) => {
    // Match Chuck v2: wipe the transcript as soon as Stop is pressed — not on the
    // next Start. Reject any late SDK partials that arrive while stop() drains.
    // Admin inactivity / max-session auto-stop may preserveTokens so the transcript stays.
    acceptResultsRef.current = false;
    userStopRef.current = true;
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
  }, [wipeTokens]);

  const clearTokens = useCallback(() => {
    acceptResultsRef.current = false;
    wipeTokens();
  }, [wipeTokens]);

  useEffect(() => {
    const watch = window.setInterval(() => {
      const client = sonioxClient.current;
      const ws = client?._websocket;
      if (!client || !ws || !isActiveState(client.state) || userStopRef.current) return;
      if (ws.readyState !== WebSocket.CLOSING && ws.readyState !== WebSocket.CLOSED) return;
      acceptResultsRef.current = false;
      client.cancel();
      setError({
        status: "websocket_error",
        message: "Transcription disconnected. Press Start to continue.",
        errorCode: undefined,
      });
    }, 2000);
    return () => {
      window.clearInterval(watch);
      cancelTokenFlush();
      sonioxClient.current?.cancel();
    };
  }, [cancelTokenFlush]);

  return {
    startTranscription,
    stopTranscription,
    clearTokens,
    state,
    finalTokens,
    nonFinalTokens,
    error,
  };
}

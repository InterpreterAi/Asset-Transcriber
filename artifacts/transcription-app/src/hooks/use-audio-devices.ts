import { useState, useEffect, useCallback, useRef } from "react";

export interface AudioDevice {
  deviceId: string;
  label: string;
}

/** Why the device list is being refreshed. */
export type MicProbeReason = "select" | "devicechange" | "refresh";

/**
 * Tab Audio must never open the headset. A device change only re-lists.
 * The mic is opened once when Mic mode is selected, or when the user presses Refresh.
 */
export function shouldOpenMicrophoneForProbe(input: {
  reason: MicProbeReason;
  micModeSelected: boolean;
  alreadyProbed: boolean;
}): boolean {
  if (input.reason === "devicechange") return false;
  if (input.reason === "refresh") return true;
  return input.micModeSelected && !input.alreadyProbed;
}

export function useAudioDevices(options?: { probeMic?: boolean }) {
  const probeMic = options?.probeMic ?? true;
  const [devices, setDevices] = useState<AudioDevice[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const probedRef = useRef(false);

  const listDevices = useCallback(async () => {
    const allDevices = await navigator.mediaDevices.enumerateDevices();
    const audioInputs = allDevices
      .filter((d) => d.kind === "audioinput")
      .map((d, i) => ({
        deviceId: d.deviceId,
        label: d.label || `Microphone ${i + 1}`,
      }))
      .filter((d) => d.deviceId);

    setDevices(audioInputs);
    setError(
      audioInputs.length === 0
        ? "No microphones found. Allow mic access and refresh."
        : null,
    );
  }, []);

  const run = useCallback(async (reason: MicProbeReason) => {
    const openMic = shouldOpenMicrophoneForProbe({
      reason,
      micModeSelected: probeMic,
      alreadyProbed: probedRef.current,
    });
    try {
      setLoading(true);
      if (openMic) {
        try {
          const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
          stream.getTracks().forEach((t) => t.stop());
          probedRef.current = true;
        } catch {
          /* permission denied — still list whatever the browser will name */
        }
      }
      await listDevices();
    } catch {
      setDevices([]);
      setError("Microphone permission denied or not available.");
    } finally {
      setLoading(false);
    }
  }, [listDevices, probeMic]);

  useEffect(() => {
    void run("select");
  }, [run]);

  useEffect(() => {
    const onChange = () => {
      void run("devicechange");
    };
    navigator.mediaDevices?.addEventListener("devicechange", onChange);
    return () => {
      navigator.mediaDevices?.removeEventListener("devicechange", onChange);
    };
  }, [run]);

  const refresh = useCallback(() => run("refresh"), [run]);

  return { devices, loading, error, refresh };
}

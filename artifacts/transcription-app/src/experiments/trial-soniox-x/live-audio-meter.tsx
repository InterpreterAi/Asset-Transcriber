import { useEffect, useState } from "react";
import { cn } from "@/lib/utils";

/**
 * Level graph for Trial / Basic / Professional Soniox X.
 * The AudioContext must already be running from the Start click. Creating it
 * after the session request leaves it suspended, so the bar stays at 0 while
 * Soniox (MediaRecorder) still hears the call.
 * The capture is cloned so this analyser is not the track Soniox records.
 */
export type LiveAudioMeterHandle = {
  getLevel: () => number;
  stop: () => void;
};

export function startLiveAudioMeter(stream: MediaStream, ctx: AudioContext): LiveAudioMeterHandle {
  let meterStream = stream;
  try {
    meterStream = stream.clone();
  } catch {
    meterStream = stream;
  }
  const source = ctx.createMediaStreamSource(meterStream);
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 256;
  source.connect(analyser);
  const samples = new Uint8Array(analyser.fftSize);
  let level = 0;
  let raf = 0;
  const tick = () => {
    if (ctx.state === "suspended") void ctx.resume().catch(() => { /* needs a gesture */ });
    analyser.getByteTimeDomainData(samples);
    let sum = 0;
    for (let i = 0; i < samples.length; i++) {
      const v = ((samples[i] ?? 128) - 128) / 128;
      sum += v * v;
    }
    level = Math.min(100, Math.sqrt(sum / (samples.length || 1)) * 500);
    raf = requestAnimationFrame(tick);
  };
  void ctx.resume().catch(() => { /* already running, or waiting for the click */ });
  raf = requestAnimationFrame(tick);
  return {
    getLevel: () => level,
    stop: () => {
      cancelAnimationFrame(raf);
      level = 0;
      try { source.disconnect(); } catch { /* already disconnected */ }
      try { analyser.disconnect(); } catch { /* already disconnected */ }
      if (meterStream !== stream) {
        meterStream.getTracks().forEach((t) => t.stop());
      }
    },
  };
}

/** Polls the meter started in the Start click. Ticks stay inside this component. */
export function LiveAudioMeter({ meter }: { meter: LiveAudioMeterHandle | null }) {
  const [level, setLevel] = useState(0);

  useEffect(() => {
    if (!meter) {
      setLevel(0);
      return;
    }
    let raf = 0;
    let lastUi = 0;
    const tick = (now: number) => {
      if (now - lastUi >= 80) {
        lastUi = now;
        setLevel(meter.getLevel());
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [meter]);

  const pct = Math.round(Math.min(100, Math.max(0, level)));
  const color =
    level > 85 ? "bg-red-500" : level > 60 ? "bg-yellow-400" : "bg-green-500";

  return (
    <div className="flex flex-col gap-1 w-full min-w-[4.5rem]">
      <div className="flex items-center justify-between gap-1 text-[10px] font-semibold tabular-nums text-muted-foreground leading-none">
        <span className="sr-only">Input level</span>
        <span aria-live="polite" aria-atomic="true">
          {pct}%
        </span>
      </div>
      <div className="h-1.5 w-full bg-gray-200 rounded-full overflow-hidden flex shadow-inner">
        <div
          className={cn("h-full rounded-full", color)}
          style={{
            width: `${pct}%`,
            transition: "width 75ms linear",
          }}
        />
      </div>
    </div>
  );
}

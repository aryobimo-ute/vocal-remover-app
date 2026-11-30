"use client";

import { useCallback, useEffect, useRef, useState } from "react";

type SoundType = "click" | "wood" | "beep";

const MIN_BPM = 20;
const MAX_BPM = 300;
const LOOKAHEAD_MS = 25; // interval pemanggilan scheduler
const SCHEDULE_AHEAD_SEC = 0.12; // jendela penjadwalan ke depan

function clampBpm(v: number) {
  if (!Number.isFinite(v)) return 120;
  return Math.min(MAX_BPM, Math.max(MIN_BPM, Math.round(v)));
}

function tempoName(bpm: number) {
  if (bpm < 40) return "Grave";
  if (bpm < 60) return "Largo";
  if (bpm < 76) return "Adagio";
  if (bpm < 108) return "Andante";
  if (bpm < 120) return "Moderato";
  if (bpm < 156) return "Allegro";
  if (bpm < 176) return "Vivace";
  return "Presto";
}

export default function MetronomeTab() {
  const [bpm, setBpm] = useState(120);
  const [beatsPerBar, setBeatsPerBar] = useState(4);
  const [subdivision, setSubdivision] = useState(1);
  const [accentFirst, setAccentFirst] = useState(true);
  const [sound, setSound] = useState<SoundType>("click");
  const [volume, setVolume] = useState(0.8);
  const [pan, setPan] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentBeat, setCurrentBeat] = useState(-1);

  // Speed trainer: BPM naik/turun bertahap tiap N birama sampai target
  const [trainerEnabled, setTrainerEnabled] = useState(false);
  const [trainerBars, setTrainerBars] = useState(4);
  const [trainerStep, setTrainerStep] = useState(5);
  const [trainerTarget, setTrainerTarget] = useState(160);
  const [trainerStartBpm, setTrainerStartBpm] = useState<number | null>(null);
  const [trainerNote, setTrainerNote] = useState<string | null>(null);

  // Nilai terbaru dibaca scheduler lewat ref agar perubahan terasa langsung
  const bpmRef = useRef(bpm);
  const beatsRef = useRef(beatsPerBar);
  const subRef = useRef(subdivision);
  const accentRef = useRef(accentFirst);
  const soundRef = useRef<SoundType>(sound);

  const ctxRef = useRef<AudioContext | null>(null);
  const gainRef = useRef<GainNode | null>(null);
  const pannerRef = useRef<StereoPannerNode | null>(null);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const visualTimeoutsRef = useRef<ReturnType<typeof setTimeout>[]>([]);
  const nextTickTimeRef = useRef(0);
  const tickIndexRef = useRef(0);
  const tapTimesRef = useRef<number[]>([]);
  const trainerEnabledRef = useRef(trainerEnabled);
  const trainerBarsRef = useRef(trainerBars);
  const trainerStepRef = useRef(trainerStep);
  const trainerTargetRef = useRef(trainerTarget);
  const barsSinceChangeRef = useRef(0);

  useEffect(() => {
    bpmRef.current = bpm;
    beatsRef.current = beatsPerBar;
    subRef.current = subdivision;
    accentRef.current = accentFirst;
    soundRef.current = sound;
  }, [bpm, beatsPerBar, subdivision, accentFirst, sound]);

  useEffect(() => {
    trainerEnabledRef.current = trainerEnabled;
    trainerBarsRef.current = trainerBars;
    trainerStepRef.current = trainerStep;
    trainerTargetRef.current = trainerTarget;
  }, [trainerEnabled, trainerBars, trainerStep, trainerTarget]);

  useEffect(() => {
    if (gainRef.current) gainRef.current.gain.value = volume;
  }, [volume]);

  useEffect(() => {
    if (pannerRef.current) pannerRef.current.pan.value = pan;
  }, [pan]);

  const playTick = useCallback(
    (time: number, kind: "accent" | "beat" | "sub") => {
      const ctx = ctxRef.current;
      const master = gainRef.current;
      if (!ctx || !master) return;

      const osc = ctx.createOscillator();
      const env = ctx.createGain();

      const baseFreq = kind === "accent" ? 1600 : kind === "beat" ? 1000 : 750;
      const level = kind === "sub" ? 0.45 : 1;
      let duration = 0.05;

      switch (soundRef.current) {
        case "wood":
          osc.type = "triangle";
          osc.frequency.setValueAtTime(baseFreq * 0.6, time);
          osc.frequency.exponentialRampToValueAtTime(
            baseFreq * 0.4,
            time + 0.04,
          );
          duration = 0.06;
          break;
        case "beep":
          osc.type = "sine";
          osc.frequency.setValueAtTime(baseFreq * 0.55, time);
          duration = 0.09;
          break;
        default:
          osc.type = "square";
          osc.frequency.setValueAtTime(baseFreq, time);
          duration = 0.03;
      }

      env.gain.setValueAtTime(0.0001, time);
      env.gain.exponentialRampToValueAtTime(level, time + 0.002);
      env.gain.exponentialRampToValueAtTime(0.0001, time + duration);

      osc.connect(env);
      env.connect(master);
      osc.start(time);
      osc.stop(time + duration + 0.02);
    },
    [],
  );

  const scheduler = useCallback(() => {
    const ctx = ctxRef.current;
    if (!ctx) return;

    while (nextTickTimeRef.current < ctx.currentTime + SCHEDULE_AHEAD_SEC) {
      const sub = subRef.current;
      const beats = beatsRef.current;
      const idx = tickIndexRef.current;
      const subPos = idx % sub;
      const beatPos = Math.floor(idx / sub) % beats;
      const when = nextTickTimeRef.current;

      const kind: "accent" | "beat" | "sub" =
        subPos !== 0
          ? "sub"
          : beatPos === 0 && accentRef.current
            ? "accent"
            : "beat";

      playTick(when, kind);

      // Speed trainer: setiap N birama penuh, tempo berubah satu langkah menuju target
      if (
        subPos === 0 &&
        beatPos === 0 &&
        idx > 0 &&
        trainerEnabledRef.current
      ) {
        barsSinceChangeRef.current += 1;
        if (barsSinceChangeRef.current >= trainerBarsRef.current) {
          barsSinceChangeRef.current = 0;
          const cur = bpmRef.current;
          const target = trainerTargetRef.current;
          if (cur !== target) {
            const stepSize = Math.max(1, trainerStepRef.current);
            const next =
              cur < target
                ? Math.min(target, cur + stepSize)
                : Math.max(target, cur - stepSize);
            bpmRef.current = next;
            const trainerDelayMs = Math.max(0, (when - ctx.currentTime) * 1000);
            const tt = setTimeout(() => {
              setBpm(next);
              setTrainerNote(
                next === target ? `Target ${target} BPM tercapai` : null,
              );
            }, trainerDelayMs);
            visualTimeoutsRef.current.push(tt);
          }
        }
      }

      if (subPos === 0) {
        const delayMs = Math.max(0, (when - ctx.currentTime) * 1000);
        const t = setTimeout(() => setCurrentBeat(beatPos), delayMs);
        visualTimeoutsRef.current.push(t);
        if (visualTimeoutsRef.current.length > 64) {
          visualTimeoutsRef.current.splice(0, 32);
        }
      }

      nextTickTimeRef.current += 60 / bpmRef.current / sub;
      tickIndexRef.current = idx + 1;
    }
  }, [playTick]);

  const stop = useCallback(() => {
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
    visualTimeoutsRef.current.forEach(clearTimeout);
    visualTimeoutsRef.current = [];
    setIsPlaying(false);
    setCurrentBeat(-1);
  }, []);

  const start = useCallback(async () => {
    if (!ctxRef.current) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext })
          .webkitAudioContext;
      const ctx = new AudioCtx();
      const gain = ctx.createGain();
      const panner = ctx.createStereoPanner();
      gain.gain.value = volume;
      panner.pan.value = pan;
      gain.connect(panner);
      panner.connect(ctx.destination);
      ctxRef.current = ctx;
      gainRef.current = gain;
      pannerRef.current = panner;
    }

    const ctx = ctxRef.current;
    if (ctx.state === "suspended") await ctx.resume();

    tickIndexRef.current = 0;
    barsSinceChangeRef.current = 0;
    setTrainerStartBpm(trainerEnabledRef.current ? bpmRef.current : null);
    setTrainerNote(null);
    nextTickTimeRef.current = ctx.currentTime + 0.06;
    scheduler();
    timerRef.current = setInterval(scheduler, LOOKAHEAD_MS);
    setIsPlaying(true);
  }, [scheduler, volume, pan]);

  // Bersihkan saat komponen ditutup (pindah tab)
  useEffect(() => {
    return () => {
      if (timerRef.current) clearInterval(timerRef.current);
      visualTimeoutsRef.current.forEach(clearTimeout);
      if (ctxRef.current) {
        ctxRef.current.close().catch(() => {});
        ctxRef.current = null;
      }
    };
  }, []);

  function handleTap() {
    const now = performance.now();
    const taps = tapTimesRef.current;
    if (taps.length && now - taps[taps.length - 1] > 2000) taps.length = 0;
    taps.push(now);
    if (taps.length > 7) taps.shift();
    if (taps.length >= 2) {
      const intervals: number[] = [];
      for (let i = 1; i < taps.length; i++)
        intervals.push(taps[i] - taps[i - 1]);
      const avg = intervals.reduce((a, b) => a + b, 0) / intervals.length;
      setBpm(clampBpm(60000 / avg));
    }
  }

  function handleReset() {
    setBpm(120);
    setBeatsPerBar(4);
    setSubdivision(1);
    setAccentFirst(true);
    setSound("click");
    setVolume(0.8);
    setPan(0);
  }

  const panLabel =
    pan === 0
      ? "Tengah"
      : pan < 0
        ? `Kiri ${Math.round(Math.abs(pan) * 100)}%`
        : `Kanan ${Math.round(pan * 100)}%`;

  return (
    <div className="space-y-5">
      <div>
        <h2 className="text-lg font-semibold">Metronome</h2>
        <p className="text-sm text-zinc-400 mt-1">
          Metronome mandiri untuk latihan. Atur tempo, birama, dan suara, lalu
          tekan Mulai.
        </p>
      </div>

      {/* Tampilan BPM */}
      <div className="rounded-xl border border-zinc-800 bg-zinc-950 p-5 space-y-4">
        <div className="flex flex-col items-center gap-1">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setBpm((b) => clampBpm(b - 1))}
              className="h-10 w-10 rounded-lg border border-zinc-700 text-lg hover:bg-zinc-800"
              aria-label="Kurangi BPM"
            >
              −
            </button>
            <input
              type="number"
              min={MIN_BPM}
              max={MAX_BPM}
              value={bpm}
              onChange={(e) => setBpm(clampBpm(Number(e.target.value)))}
              className="w-28 rounded-lg border border-zinc-700 bg-zinc-900 px-2 py-2 text-center text-4xl font-mono font-semibold text-emerald-400 focus:border-emerald-500 focus:outline-none"
            />
            <button
              type="button"
              onClick={() => setBpm((b) => clampBpm(b + 1))}
              className="h-10 w-10 rounded-lg border border-zinc-700 text-lg hover:bg-zinc-800"
              aria-label="Tambah BPM"
            >
              +
            </button>
          </div>
          <span className="text-xs text-zinc-400">BPM · {tempoName(bpm)}</span>
        </div>

        <input
          type="range"
          min={MIN_BPM}
          max={MAX_BPM}
          value={bpm}
          onChange={(e) => setBpm(clampBpm(Number(e.target.value)))}
          className="w-full accent-emerald-500"
        />

        {/* Indikator ketukan */}
        <div className="flex flex-wrap justify-center gap-2 pt-1">
          {Array.from({ length: beatsPerBar }).map((_, i) => {
            const active = isPlaying && currentBeat === i;
            const isFirst = i === 0 && accentFirst;
            return (
              <div
                key={i}
                className={`h-5 w-5 rounded-full border transition-colors duration-75 ${
                  active
                    ? isFirst
                      ? "bg-amber-400 border-amber-300"
                      : "bg-emerald-400 border-emerald-300"
                    : "bg-zinc-800 border-zinc-700"
                }`}
              />
            );
          })}
        </div>

        <div className="flex flex-wrap gap-3">
          <button
            type="button"
            onClick={isPlaying ? stop : start}
            className={`flex-1 min-w-[140px] rounded-lg px-4 py-2.5 text-sm font-medium text-white ${
              isPlaying
                ? "bg-red-600 hover:bg-red-500"
                : "bg-emerald-600 hover:bg-emerald-500"
            }`}
          >
            {isPlaying ? "Berhenti" : "Mulai"}
          </button>
          <button
            type="button"
            onClick={handleTap}
            className="rounded-lg border border-zinc-700 px-4 py-2.5 text-sm font-medium text-zinc-200 hover:bg-zinc-800"
          >
            Tap BPM
          </button>
          <button
            type="button"
            onClick={handleReset}
            className="rounded-lg border border-zinc-700 px-4 py-2.5 text-sm font-medium text-zinc-200 hover:bg-zinc-800"
          >
            Reset
          </button>
        </div>
      </div>

      {/* Pengaturan */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
        <label className="space-y-1">
          <span className="block text-zinc-400">Ketukan per birama</span>
          <select
            value={beatsPerBar}
            onChange={(e) => setBeatsPerBar(Number(e.target.value))}
            className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-2.5 py-2 text-zinc-100"
          >
            {Array.from({ length: 12 }, (_, i) => i + 1).map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        </label>

        <label className="space-y-1">
          <span className="block text-zinc-400">Subdivisi</span>
          <select
            value={subdivision}
            onChange={(e) => setSubdivision(Number(e.target.value))}
            className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-2.5 py-2 text-zinc-100"
          >
            <option value={1}>Tanpa (1 ketukan)</option>
            <option value={2}>Not 1/8 (2 per ketukan)</option>
            <option value={3}>Triplet (3 per ketukan)</option>
            <option value={4}>Not 1/16 (4 per ketukan)</option>
          </select>
        </label>

        <label className="space-y-1">
          <span className="block text-zinc-400">Suara</span>
          <select
            value={sound}
            onChange={(e) => setSound(e.target.value as SoundType)}
            className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-2.5 py-2 text-zinc-100"
          >
            <option value="click">Click</option>
            <option value="wood">Wood block</option>
            <option value="beep">Beep</option>
          </select>
        </label>

        <label className="inline-flex items-center gap-2 cursor-pointer rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 self-end h-[38px]">
          <input
            type="checkbox"
            checked={accentFirst}
            onChange={(e) => setAccentFirst(e.target.checked)}
            className="accent-emerald-500"
          />
          <span className="text-zinc-200">Aksen di ketukan pertama</span>
        </label>

        <label className="space-y-1">
          <span className="flex justify-between text-zinc-400">
            <span>Volume</span>
            <span className="font-mono">{Math.round(volume * 100)}%</span>
          </span>
          <input
            type="range"
            min={0}
            max={1}
            step={0.01}
            value={volume}
            onChange={(e) => setVolume(Number(e.target.value))}
            className="w-full accent-emerald-500"
          />
        </label>

        <label className="space-y-1">
          <span className="flex justify-between text-zinc-400">
            <span>Panning</span>
            <span className="font-mono">{panLabel}</span>
          </span>
          <input
            type="range"
            min={-1}
            max={1}
            step={0.05}
            value={pan}
            onChange={(e) => setPan(Number(e.target.value))}
            onDoubleClick={() => setPan(0)}
            className="w-full accent-emerald-500"
          />
        </label>
      </div>

      {/* Speed Trainer */}
      <div className="rounded-xl border border-zinc-800 bg-zinc-950 p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-sm font-semibold text-zinc-100">
            Speed Trainer
          </span>
          <label className="inline-flex items-center gap-2 text-xs cursor-pointer">
            <input
              type="checkbox"
              checked={trainerEnabled}
              onChange={(e) => setTrainerEnabled(e.target.checked)}
              className="accent-emerald-500"
            />
            <span>Aktifkan</span>
          </label>
        </div>
        <p className="text-xs text-zinc-400">
          Mulai dari BPM di atas, lalu tempo berubah bertahap sampai target.
          Cocok untuk melatih lagu atau scale dari lambat ke cepat.
        </p>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
          <label className="space-y-1">
            <span className="block text-zinc-400">Ubah tiap (birama)</span>
            <input
              type="number"
              min={1}
              max={64}
              value={trainerBars}
              disabled={!trainerEnabled}
              onChange={(e) =>
                setTrainerBars(
                  Math.max(
                    1,
                    Math.min(64, Math.round(Number(e.target.value) || 1)),
                  ),
                )
              }
              className="w-full rounded-lg border border-zinc-700 bg-zinc-900 px-2.5 py-2 text-zinc-100 disabled:opacity-50"
            />
          </label>
          <label className="space-y-1">
            <span className="block text-zinc-400">Langkah (BPM)</span>
            <input
              type="number"
              min={1}
              max={50}
              value={trainerStep}
              disabled={!trainerEnabled}
              onChange={(e) =>
                setTrainerStep(
                  Math.max(
                    1,
                    Math.min(50, Math.round(Number(e.target.value) || 1)),
                  ),
                )
              }
              className="w-full rounded-lg border border-zinc-700 bg-zinc-900 px-2.5 py-2 text-zinc-100 disabled:opacity-50"
            />
          </label>
          <label className="space-y-1">
            <span className="block text-zinc-400">Target BPM</span>
            <input
              type="number"
              min={MIN_BPM}
              max={MAX_BPM}
              value={trainerTarget}
              disabled={!trainerEnabled}
              onChange={(e) =>
                setTrainerTarget(clampBpm(Number(e.target.value)))
              }
              className="w-full rounded-lg border border-zinc-700 bg-zinc-900 px-2.5 py-2 text-zinc-100 disabled:opacity-50"
            />
          </label>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs">
          {trainerEnabled && (
            <span className="rounded bg-zinc-800 px-2 py-0.5 font-mono text-emerald-400">
              {bpm} → {trainerTarget} BPM, {trainerStep >= 0 ? "±" : ""}
              {trainerStep} tiap {trainerBars} birama
            </span>
          )}
          {trainerNote && <span className="text-amber-300">{trainerNote}</span>}
          {!isPlaying &&
            trainerStartBpm !== null &&
            trainerStartBpm !== bpm && (
              <button
                type="button"
                onClick={() => setBpm(trainerStartBpm)}
                className="rounded-md border border-zinc-700 px-2.5 py-1 text-zinc-200 hover:bg-zinc-800"
              >
                Kembali ke BPM awal ({trainerStartBpm})
              </button>
            )}
        </div>
      </div>

      <p className="text-xs text-zinc-500">
        Metronome akan berhenti jika kamu pindah ke tab lain.
      </p>
    </div>
  );
}

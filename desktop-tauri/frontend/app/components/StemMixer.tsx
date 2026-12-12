"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { subscribeLyricsEvents } from "../lib/api";
import {
  isTrackOffline,
  loadOfflineKey,
  loadOfflineLyrics,
  loadOfflineStemBuffer,
} from "../lib/offlineStorage";
import {
  computeOnsetEnvelope,
  createInitialTracks,
  detectMusicStartSec,
  GATE_TOLERANCE_BEATS,
  mapLoopPos,
  mod,
  readSettings,
  snapToOnset,
  type LoopRuntime,
  type OnsetData,
} from "../lib/audio/onsetAnalysis";
import {
  audioBufferToWavBlob,
  createPitchNode,
  type PitchNodeInfo,
} from "../lib/audio/pitchWorklet";
import {
  ALL_STEMS,
  DEFAULT_TRACK,
  MAX_USER_PRESETS,
  MIN_LOOP_SEC,
  PITCH_MAX,
  PITCH_MIN,
  type BuiltinPreset,
  type KeyInfo,
  type LyricLine,
  type LyricsResponse,
  type MixerSettings,
  type StemName,
  type TrackControl,
  type UserPreset,
} from "../lib/types";
import ChannelStripGrid from "./mixer/ChannelStripGrid";
import KaraokeLyricsPanel from "./mixer/KaraokeLyricsPanel";
import LoopPanel from "./mixer/LoopPanel";
import MetronomeSyncPanel from "./mixer/MetronomeSyncPanel";
import MixerTransport from "./mixer/MixerTransport";
import PitchKeyPanel from "./mixer/PitchKeyPanel";
import PresetPanel from "./mixer/PresetPanel";
import TimelineBar from "./mixer/TimelineBar";

export default function StemMixer({
  apiUrl,
  jobId,
  stems,
  serverConnected = true,
  initialBpm = 120,
  initialBeatOffset = 0,
  initialSettings = null,
  onSyncChange,
  onSettingsChange,
  onLoadingStemsChange,
}: {
  apiUrl: string;
  jobId: string;
  stems: StemName[];
  serverConnected?: boolean;
  initialBpm?: number;
  initialBeatOffset?: number;
  initialSettings?: MixerSettings | null;
  onSyncChange?: (jobId: string, bpm: number, beatOffsetSec: number) => void;
  onSettingsChange?: (jobId: string, settings: MixerSettings) => void;
  onLoadingStemsChange?: (loading: boolean) => void;
}) {
  const [seed] = useState(() => readSettings(initialSettings));

  const [buffers, setBuffers] = useState<
    Partial<Record<StemName, AudioBuffer>>
  >({});
  const [loadingStems, setLoadingStems] = useState(true);
  const [loadProgress, setLoadProgress] = useState<{
    completed: number;
    total: number;
    currentStem: StemName | null;
    isOffline: boolean;
    phase: "reading" | "decoding";
  }>({
    completed: 0,
    total: stems.length,
    currentStem: stems[0] ?? null,
    isOffline: false,
    phase: "reading",
  });
  const [loadError, setLoadError] = useState<string | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [duration, setDuration] = useState(0);
  const [currentTime, setCurrentTime] = useState(0);
  const [playbackRate, setPlaybackRate] = useState<number>(seed.playbackRate);
  const [beatFlash, setBeatFlash] = useState<"none" | "down" | "beat">("none");

  const [masterStemsVolume, setMasterStemsVolume] = useState<number>(
    seed.masterStemsVolume,
  );
  const [tracks, setTracks] = useState<Record<StemName, TrackControl>>(
    seed.tracks,
  );

  const [metroEnabled, setMetroEnabled] = useState(seed.metroEnabled);
  const [bpm, setBpm] = useState<number>(initialBpm);
  const [beatOffsetSec, setBeatOffsetSec] = useState<number>(initialBeatOffset);
  const [metroVolume, setMetroVolume] = useState(seed.metroVolume);
  const [metroPan, setMetroPan] = useState(seed.metroPan);
  const [exporting, setExporting] = useState(false);

  const [gateEnabled, setGateEnabled] = useState(seed.gateEnabled);
  const [musicStartAuto, setMusicStartAuto] = useState(0);
  const [customStart, setCustomStart] = useState<number | null>(
    seed.customStart,
  );
  const [analyzing, setAnalyzing] = useState(false);
  const [analyzeMsg, setAnalyzeMsg] = useState<string | null>(null);

  const [pitchSemitones, setPitchSemitones] = useState<number>(
    seed.pitchSemitones,
  );
  const [pitchNotice, setPitchNotice] = useState<string | null>(null);
  const [loopEnabled, setLoopEnabled] = useState<boolean>(seed.loopEnabled);
  const [loopA, setLoopA] = useState<number | null>(seed.loopA);
  const [loopB, setLoopB] = useState<number | null>(seed.loopB);
  const [loopMsg, setLoopMsg] = useState<string | null>(null);
  const [userPresets, setUserPresets] = useState<UserPreset[]>(
    seed.userPresets,
  );
  const [presetName, setPresetName] = useState("");
  const [presetMsg, setPresetMsg] = useState<string | null>(null);
  const [keyInfo, setKeyInfo] = useState<KeyInfo | null>(null);
  const [keyLoading, setKeyLoading] = useState(false);
  const [keyMsg, setKeyMsg] = useState<string | null>(null);

  const [lyricLines, setLyricLines] = useState<LyricLine[]>([]);
  const [lyricsStatus, setLyricsStatus] =
    useState<LyricsResponse["status"]>("none");
  const [lyricsProgress, setLyricsProgress] = useState<number>(0);
  const [lyricsProgressMsg, setLyricsProgressMsg] = useState<string>("");
  const [lyricsMsg, setLyricsMsg] = useState<string | null>(null);
  const [lyricsLangChoice, setLyricsLangChoice] = useState("auto");
  const [lyricsLangUsed, setLyricsLangUsed] = useState("auto");

  const gateRef = useRef<number | null>(null);
  const onsetRef = useRef<OnsetData | null>(null);
  const playTokenRef = useRef<number>(0);
  const autoAnalyzedRef = useRef<string | null>(null);
  const onSyncRef = useRef(onSyncChange);

  const pitchRef = useRef<number>(seed.pitchSemitones);
  const loopCfgRef = useRef<{
    enabled: boolean;
    a: number | null;
    b: number | null;
  }>({ enabled: seed.loopEnabled, a: seed.loopA, b: seed.loopB });
  const loopRef = useRef<LoopRuntime>({ active: false, a: 0, b: 0 });
  const loopSchedUntilRef = useRef<number>(Number.NEGATIVE_INFINITY);

  const syncedSeedKeyRef = useRef<string>(
    `${jobId}|${initialBpm}|${initialBeatOffset}`,
  );
  const tapTimesRef = useRef<number[]>([]);
  const bpmRef = useRef<number>(initialBpm);
  const beatOffsetRef = useRef<number>(initialBeatOffset);
  const rateRef = useRef<number>(seed.playbackRate);
  const masterStemsVolRef = useRef<number>(seed.masterStemsVolume);
  const tracksRef = useRef<Record<StemName, TrackControl>>(tracks);
  const metroRef = useRef({
    enabled: metroEnabled,
    volume: metroVolume,
    pan: metroPan,
  });

  const ctxRef = useRef<AudioContext | null>(null);
  const masterStemsGainRef = useRef<GainNode | null>(null);
  const stemSourcesRef = useRef<
    Partial<
      Record<
        StemName,
        {
          source: AudioBufferSourceNode;
          gain: GainNode;
          panner: StereoPannerNode;
        }
      >
    >
  >({});
  const metroGainRef = useRef<GainNode | null>(null);
  const metroPannerRef = useRef<StereoPannerNode | null>(null);
  const scheduledOscsRef = useRef<Set<OscillatorNode>>(new Set());
  const flashTimeoutRef = useRef<number | null>(null);
  const metroTimerRef = useRef<number | null>(null);
  const playheadRafRef = useRef<number | null>(null);
  const nextBeatIndexRef = useRef<number>(0);
  const anchorCtxTimeRef = useRef<number>(0);
  const anchorSongTimeRef = useRef<number>(0);
  const currentSongPosRef = useRef<number>(0);
  const isPlayingRef = useRef<boolean>(false);

  useEffect(() => {
    onSyncRef.current = onSyncChange;
  }, [onSyncChange]);

  useEffect(() => {
    gateRef.current = gateEnabled ? (customStart ?? musicStartAuto) : null;
  }, [gateEnabled, customStart, musicStartAuto]);

  useEffect(() => {
    bpmRef.current = bpm;
  }, [bpm]);

  useEffect(() => {
    beatOffsetRef.current = beatOffsetSec;
  }, [beatOffsetSec]);

  useEffect(() => {
    rateRef.current = playbackRate;
  }, [playbackRate]);

  useEffect(() => {
    pitchRef.current = pitchSemitones;
  }, [pitchSemitones]);

  useEffect(() => {
    loopCfgRef.current = { enabled: loopEnabled, a: loopA, b: loopB };
  }, [loopEnabled, loopA, loopB]);

  useEffect(() => {
    masterStemsVolRef.current = masterStemsVolume;
    if (masterStemsGainRef.current) {
      masterStemsGainRef.current.gain.value = masterStemsVolume;
    }
  }, [masterStemsVolume]);

  useEffect(() => {
    tracksRef.current = tracks;
  }, [tracks]);

  useEffect(() => {
    metroRef.current = {
      enabled: metroEnabled,
      volume: metroVolume,
      pan: metroPan,
    };
  }, [metroEnabled, metroVolume, metroPan]);

  const settingsSnapshot = useMemo<MixerSettings>(
    () => ({
      masterStemsVolume,
      tracks,
      playbackRate,
      metroEnabled,
      metroVolume,
      metroPan,
      gateEnabled,
      customStart,
      pitchSemitones,
      loopEnabled,
      loopA,
      loopB,
      userPresets,
    }),
    [
      masterStemsVolume,
      tracks,
      playbackRate,
      metroEnabled,
      metroVolume,
      metroPan,
      gateEnabled,
      customStart,
      pitchSemitones,
      loopEnabled,
      loopA,
      loopB,
      userPresets,
    ],
  );
  const lastSavedSettingsRef = useRef<string>(JSON.stringify(settingsSnapshot));
  const latestSettingsRef = useRef<MixerSettings>(settingsSnapshot);
  const onSettingsRef = useRef(onSettingsChange);

  useEffect(() => {
    onSettingsRef.current = onSettingsChange;
  }, [onSettingsChange]);

  useEffect(() => {
    latestSettingsRef.current = settingsSnapshot;
  }, [settingsSnapshot]);

  useEffect(() => {
    const json = JSON.stringify(settingsSnapshot);
    if (json === lastSavedSettingsRef.current) return;
    const t = window.setTimeout(() => {
      lastSavedSettingsRef.current = json;
      onSettingsRef.current?.(jobId, settingsSnapshot);
    }, 600);
    return () => window.clearTimeout(t);
  }, [settingsSnapshot, jobId]);

  useEffect(() => {
    return () => {
      const json = JSON.stringify(latestSettingsRef.current);
      if (json !== lastSavedSettingsRef.current) {
        lastSavedSettingsRef.current = json;
        onSettingsRef.current?.(jobId, latestSettingsRef.current);
      }
    };
  }, [jobId]);

  const clearScheduledClicks = useCallback(() => {
    scheduledOscsRef.current.forEach((osc) => {
      try {
        osc.stop();
        osc.disconnect();
      } catch {
        // Abaikan
      }
    });
    scheduledOscsRef.current.clear();
  }, []);

  const getCurrentSongPos = useCallback((): number => {
    if (!isPlayingRef.current || !ctxRef.current) {
      return currentSongPosRef.current;
    }
    const elapsedAudioSec =
      (ctxRef.current.currentTime - anchorCtxTimeRef.current) * rateRef.current;
    return Math.max(
      0,
      Math.min(
        duration || Infinity,
        mapLoopPos(
          anchorSongTimeRef.current + elapsedAudioSec,
          loopRef.current,
        ),
      ),
    );
  }, [duration]);

  const stopAudioNodes = useCallback(() => {
    isPlayingRef.current = false;
    if (metroTimerRef.current) {
      clearInterval(metroTimerRef.current);
      metroTimerRef.current = null;
    }
    if (playheadRafRef.current) {
      cancelAnimationFrame(playheadRafRef.current);
      playheadRafRef.current = null;
    }
    if (flashTimeoutRef.current) {
      clearTimeout(flashTimeoutRef.current);
      flashTimeoutRef.current = null;
    }
    setBeatFlash("none");
    clearScheduledClicks();
    Object.values(stemSourcesRef.current).forEach((ns) => {
      try {
        ns?.source.stop();
        ns?.source.disconnect();
      } catch {
        // Abaikan
      }
    });
    stemSourcesRef.current = {};
    masterStemsGainRef.current = null;
    metroGainRef.current = null;
    metroPannerRef.current = null;
  }, [clearScheduledClicks]);

  const triggerVisualFlash = useCallback((isDownbeat: boolean) => {
    setBeatFlash(isDownbeat ? "down" : "beat");
    if (flashTimeoutRef.current) {
      clearTimeout(flashTimeoutRef.current);
    }
    flashTimeoutRef.current = window.setTimeout(() => {
      setBeatFlash("none");
    }, 90);
  }, []);

  const scheduleMetronomeClickAtCtxTime = useCallback(
    (ctxTime: number, isDownbeat: boolean) => {
      const ctx = ctxRef.current;
      if (!ctx || !metroGainRef.current) return;
      if (ctxTime < ctx.currentTime - 0.005) return;

      const safeStart = Math.max(ctx.currentTime, ctxTime);
      const osc = ctx.createOscillator();
      const clickGain = ctx.createGain();
      osc.type = "triangle";
      osc.frequency.setValueAtTime(isDownbeat ? 1100 : 780, safeStart);

      clickGain.gain.setValueAtTime(0.0001, safeStart);
      clickGain.gain.exponentialRampToValueAtTime(1.0, safeStart + 0.002);
      clickGain.gain.exponentialRampToValueAtTime(0.0001, safeStart + 0.04);

      osc.connect(clickGain);
      clickGain.connect(metroGainRef.current);

      scheduledOscsRef.current.add(osc);
      osc.onended = () => {
        scheduledOscsRef.current.delete(osc);
        try {
          osc.disconnect();
          clickGain.disconnect();
        } catch {
          // Abaikan
        }
      };

      const delayMs = Math.max(0, (safeStart - ctx.currentTime) * 1000);
      window.setTimeout(() => {
        if (isPlayingRef.current) {
          triggerVisualFlash(isDownbeat);
        }
      }, delayMs);

      osc.start(safeStart);
      osc.stop(safeStart + 0.045);
    },
    [triggerVisualFlash],
  );

  const resetAndRunMetronomeFromSongTime = useCallback(
    (fromSongSec: number) => {
      clearScheduledClicks();
      if (metroTimerRef.current) {
        clearInterval(metroTimerRef.current);
        metroTimerRef.current = null;
      }

      const ctx = ctxRef.current;
      if (!ctx || !isPlayingRef.current) return;

      const safeBpm = Math.max(40, Math.min(240, bpmRef.current || 120));
      const beatSec = 60 / safeBpm;
      const offset = beatOffsetRef.current || 0;

      const k = Math.ceil((fromSongSec - offset) / beatSec - 1e-4);
      nextBeatIndexRef.current = k;
      loopSchedUntilRef.current = Number.NEGATIVE_INFINITY;

      const pumpClicks = () => {
        const currentCtx = ctxRef.current;
        if (!currentCtx || !isPlayingRef.current) return;

        const activeBpm = Math.max(40, Math.min(240, bpmRef.current || 120));
        const activeBeatSec = 60 / activeBpm;
        const activeOffset = beatOffsetRef.current || 0;
        const activeRate = Math.max(0.25, rateRef.current || 1);

        const elapsedAudioSec =
          (currentCtx.currentTime - anchorCtxTimeRef.current) * activeRate;
        const nowSongSec = anchorSongTimeRef.current + elapsedAudioSec;
        const lookaheadSongSec = nowSongSec + 0.2 * activeRate;

        const gate = gateRef.current;
        const startIdx =
          gate === null
            ? Number.NEGATIVE_INFINITY
            : Math.ceil(
                (gate - activeOffset) / activeBeatSec - GATE_TOLERANCE_BEATS,
              );

        const loop = loopRef.current;
        if (loop.active) {
          const loopLen = loop.b - loop.a;
          const earliest = nowSongSec - 0.015 * activeRate;
          if (loopSchedUntilRef.current === Number.NEGATIVE_INFINITY) {
            loopSchedUntilRef.current = earliest;
          }
          let segStart = Math.max(loopSchedUntilRef.current, earliest);
          while (segStart < lookaheadSongSec - 1e-9) {
            const nextBoundary =
              segStart < loop.b - 1e-9
                ? loop.b
                : loop.b +
                  (Math.floor((segStart - loop.b) / loopLen + 1e-9) + 1) *
                    loopLen;
            const segEnd = Math.min(lookaheadSongSec, nextBoundary);
            const sStart = mapLoopPos(segStart, loop);
            const sEnd = sStart + (segEnd - segStart);
            let bk = Math.ceil((sStart - activeOffset) / activeBeatSec - 1e-6);
            while (true) {
              const beatSongTime = activeOffset + bk * activeBeatSec;
              if (beatSongTime >= sEnd - 1e-9) break;
              if (bk >= startIdx) {
                const linT = segStart + (beatSongTime - sStart);
                const targetCtxTime =
                  anchorCtxTimeRef.current +
                  (linT - anchorSongTimeRef.current) / activeRate;
                const rel = gate === null ? bk : bk - startIdx;
                scheduleMetronomeClickAtCtxTime(
                  targetCtxTime,
                  mod(rel, 4) === 0,
                );
              }
              bk += 1;
            }
            segStart = segEnd;
          }
          loopSchedUntilRef.current = Math.max(
            loopSchedUntilRef.current,
            lookaheadSongSec,
          );
          return;
        }

        while (true) {
          const idx = nextBeatIndexRef.current;
          const beatSongTime = activeOffset + idx * activeBeatSec;
          if (beatSongTime > lookaheadSongSec) break;

          if (
            idx >= startIdx &&
            beatSongTime >= nowSongSec - 0.015 * activeRate
          ) {
            const deltaSongSec = beatSongTime - anchorSongTimeRef.current;
            const targetCtxTime =
              anchorCtxTimeRef.current + deltaSongSec / activeRate;
            const rel = gate === null ? idx : idx - startIdx;
            scheduleMetronomeClickAtCtxTime(targetCtxTime, mod(rel, 4) === 0);
          }
          nextBeatIndexRef.current += 1;
        }
      };

      pumpClicks();
      metroTimerRef.current = window.setInterval(pumpClicks, 25);
    },
    [clearScheduledClicks, scheduleMetronomeClickAtCtxTime],
  );

  useEffect(() => {
    const nextSeedKey = `${jobId}|${initialBpm}|${initialBeatOffset}`;
    if (syncedSeedKeyRef.current === nextSeedKey) return;
    syncedSeedKeyRef.current = nextSeedKey;

    const timer = window.setTimeout(() => {
      setBpm(initialBpm);
      bpmRef.current = initialBpm;
      setBeatOffsetSec(initialBeatOffset);
      beatOffsetRef.current = initialBeatOffset;
      if (isPlayingRef.current) {
        resetAndRunMetronomeFromSongTime(getCurrentSongPos());
      }
    }, 0);

    return () => window.clearTimeout(timer);
  }, [
    jobId,
    initialBpm,
    initialBeatOffset,
    getCurrentSongPos,
    resetAndRunMetronomeFromSongTime,
  ]);

  const startPlaybackFromOffset = useCallback(
    async (offsetSec: number, rateToUse: number) => {
      if (loadingStems || duration <= 0) return;
      const clampedOffset = Math.max(0, Math.min(duration, offsetSec));
      const token = ++playTokenRef.current;

      stopAudioNodes();
      if (ctxRef.current) {
        await ctxRef.current.close().catch(() => {});
        ctxRef.current = null;
      }
      if (token !== playTokenRef.current) return;

      if (clampedOffset >= duration) {
        currentSongPosRef.current = 0;
        setCurrentTime(0);
        setIsPlaying(false);
        return;
      }

      const lc = loopCfgRef.current;
      loopRef.current =
        lc.enabled &&
        lc.a !== null &&
        lc.b !== null &&
        lc.b - lc.a >= MIN_LOOP_SEC &&
        clampedOffset < lc.b
          ? { active: true, a: lc.a, b: Math.min(lc.b, duration) }
          : { active: false, a: 0, b: 0 };

      const ctx = new AudioContext();
      if (ctx.state === "suspended") {
        await ctx.resume().catch(() => {});
      }
      let pitchNode: PitchNodeInfo | null = null;
      if (pitchRef.current !== 0) {
        pitchNode = await createPitchNode(ctx, pitchRef.current);
      }
      if (token !== playTokenRef.current) {
        ctx.close().catch(() => {});
        return;
      }
      ctxRef.current = ctx;
      setPitchNotice(
        pitchRef.current === 0
          ? null
          : !pitchNode
            ? "Pitch shift tidak tersedia di environment ini."
            : pitchNode.mode === "compat"
              ? "Mode kompatibilitas aktif: transpose berjalan di main thread."
              : null,
      );

      const masterStemsGain = ctx.createGain();
      masterStemsGain.gain.value = masterStemsVolRef.current;
      if (pitchNode) {
        masterStemsGain.connect(pitchNode.node);
        pitchNode.node.connect(ctx.destination);
      } else {
        masterStemsGain.connect(ctx.destination);
      }
      masterStemsGainRef.current = masterStemsGain;

      const metroGain = ctx.createGain();
      metroGain.gain.value = metroRef.current.enabled
        ? metroRef.current.volume
        : 0;
      const metroPanner = ctx.createStereoPanner();
      metroPanner.pan.value = metroRef.current.pan;
      metroGain.connect(metroPanner);
      if (pitchNode) {
        const metroDelay = ctx.createDelay(0.5);
        metroDelay.delayTime.value = pitchNode.latencySamples / ctx.sampleRate;
        metroPanner.connect(metroDelay);
        metroDelay.connect(ctx.destination);
      } else {
        metroPanner.connect(ctx.destination);
      }
      metroGainRef.current = metroGain;
      metroPannerRef.current = metroPanner;

      const currentTracks = tracksRef.current;
      const hasSolo = stems.some((s) => currentTracks[s]?.solo);

      const startCtxTime = ctx.currentTime + 0.05;
      anchorCtxTimeRef.current = startCtxTime;
      anchorSongTimeRef.current = clampedOffset;
      currentSongPosRef.current = clampedOffset;
      setCurrentTime(clampedOffset);

      for (const s of stems) {
        const buf = buffers[s];
        if (!buf) continue;
        const ctrl = currentTracks[s] ?? DEFAULT_TRACK;

        const source = ctx.createBufferSource();
        source.buffer = buf;
        source.playbackRate.value = rateToUse;

        const gain = ctx.createGain();
        const audible = !ctrl.muted && (!hasSolo || ctrl.solo);
        gain.gain.value = audible ? ctrl.volume : 0;

        const panner = ctx.createStereoPanner();
        panner.pan.value = ctrl.pan;

        source.connect(gain);
        gain.connect(panner);
        panner.connect(masterStemsGain);

        if (loopRef.current.active) {
          source.loop = true;
          source.loopStart = loopRef.current.a;
          source.loopEnd = loopRef.current.b;
        }

        source.start(startCtxTime, clampedOffset);
        stemSourcesRef.current[s] = { source, gain, panner };
      }

      isPlayingRef.current = true;
      setIsPlaying(true);
      resetAndRunMetronomeFromSongTime(clampedOffset);

      const tickPlayhead = () => {
        if (!ctxRef.current || !isPlayingRef.current) return;
        const elapsedAudioSec =
          (ctxRef.current.currentTime - anchorCtxTimeRef.current) *
          rateRef.current;
        const linPos = Math.max(
          clampedOffset,
          anchorSongTimeRef.current + elapsedAudioSec,
        );

        if (!loopRef.current.active && linPos >= duration) {
          currentSongPosRef.current = 0;
          setCurrentTime(0);
          stopAudioNodes();
          ctxRef.current?.close().catch(() => {});
          ctxRef.current = null;
          setIsPlaying(false);
          return;
        }

        const nextPos = mapLoopPos(linPos, loopRef.current);
        currentSongPosRef.current = nextPos;
        setCurrentTime(nextPos);
        playheadRafRef.current = requestAnimationFrame(tickPlayhead);
      };

      playheadRafRef.current = requestAnimationFrame(tickPlayhead);
    },
    [
      buffers,
      duration,
      loadingStems,
      resetAndRunMetronomeFromSongTime,
      stems,
      stopAudioNodes,
    ],
  );

  useEffect(() => {
    let cancelled = false;
    async function loadAll() {
      setLoadingStems(true);
      onLoadingStemsChange?.(true);
      setLoadError(null);
      let tempCtx: AudioContext | null = null;

      try {
        tempCtx = new AudioContext();
        const loaded: Partial<Record<StemName, AudioBuffer>> = {};
        let maxDur = 0;

        const useOffline = isTrackOffline(jobId);
        if (!useOffline && !serverConnected) {
          throw new Error(
            "Server PC tidak terhubung dan lagu ini belum disimpan untuk mode offline.",
          );
        }

        let completedCount = 0;
        setLoadProgress({
          completed: 0,
          total: stems.length,
          currentStem: stems[0] ?? null,
          isOffline: useOffline,
          phase: "reading",
        });

        // Batasi konkurensi ke 2 (offline lokal) / 4 (online HTTP) agar memori WebView & pool koneksi aman
        const queue = [...stems];
        const workerCount = Math.min(useOffline ? 2 : 4, queue.length);
        await Promise.all(
          Array.from({ length: workerCount }, async () => {
            while (queue.length > 0 && !cancelled) {
              const s = queue.shift();
              if (!s) break;
              setLoadProgress({
                completed: completedCount,
                total: stems.length,
                currentStem: s,
                isOffline: useOffline,
                phase: "reading",
              });
              let arr: ArrayBuffer;
              if (useOffline) {
                arr = await loadOfflineStemBuffer(jobId, s);
              } else {
                const res = await fetch(`${apiUrl}/stem/${jobId}/${s}`);
                if (!res.ok) {
                  throw new Error(
                    `Gagal memuat stem '${s}' (status ${res.status})`,
                  );
                }
                arr = await res.arrayBuffer();
              }
              if (cancelled) break;
              setLoadProgress({
                completed: completedCount,
                total: stems.length,
                currentStem: s,
                isOffline: useOffline,
                phase: "decoding",
              });
              const decoded = await tempCtx!.decodeAudioData(arr);
              loaded[s] = decoded;
              if (decoded.duration > maxDur) maxDur = decoded.duration;
              completedCount += 1;
              if (!cancelled) {
                setLoadProgress({
                  completed: completedCount,
                  total: stems.length,
                  currentStem: s,
                  isOffline: useOffline,
                  phase: "decoding",
                });
              }
            }
          }),
        );

        if (!cancelled) {
          const loadedList = Object.values(loaded).filter(
            (b): b is AudioBuffer => Boolean(b),
          );
          const onsetSource = loaded.drums ?? loadedList[0];
          onsetRef.current = onsetSource
            ? computeOnsetEnvelope(onsetSource)
            : null;
          setMusicStartAuto(detectMusicStartSec(loadedList));
          setBuffers(loaded);
          setDuration(maxDur);
          setCurrentTime(0);
          currentSongPosRef.current = 0;
        }
      } catch (err) {
        if (!cancelled) {
          setLoadError(
            err instanceof Error
              ? err.message
              : "Gagal memuat file audio stem.",
          );
        }
      } finally {
        if (tempCtx) {
          await tempCtx.close().catch(() => {});
        }
        if (!cancelled) {
          setLoadingStems(false);
          onLoadingStemsChange?.(false);
        }
      }
    }

    loadAll();
    return () => {
      cancelled = true;
      onLoadingStemsChange?.(false);
    };
  }, [apiUrl, jobId, stems, serverConnected, onLoadingStemsChange]);

  useEffect(() => {
    const hasSolo = stems.some((s) => tracks[s]?.solo);
    for (const s of stems) {
      const nodeSet = stemSourcesRef.current[s];
      const ctrl = tracks[s];
      if (!nodeSet || !ctrl) continue;

      const audible = !ctrl.muted && (!hasSolo || ctrl.solo);
      nodeSet.gain.gain.value = audible ? ctrl.volume : 0;
      nodeSet.panner.pan.value = ctrl.pan;
    }
  }, [tracks, stems, isPlaying]);

  useEffect(() => {
    if (metroGainRef.current) {
      metroGainRef.current.gain.value = metroEnabled ? metroVolume : 0;
    }
    if (metroPannerRef.current) {
      metroPannerRef.current.pan.value = metroPan;
    }
  }, [metroEnabled, metroVolume, metroPan]);

  const handlePlay = useCallback(async () => {
    if (isPlayingRef.current || loadingStems) return;
    await startPlaybackFromOffset(currentSongPosRef.current, rateRef.current);
  }, [loadingStems, startPlaybackFromOffset]);

  const handlePause = useCallback(async () => {
    if (!isPlayingRef.current || !ctxRef.current) return;
    playTokenRef.current += 1;
    const pausedAt = Math.min(duration, getCurrentSongPos());
    currentSongPosRef.current = pausedAt;
    setCurrentTime(pausedAt);
    stopAudioNodes();
    await ctxRef.current.close().catch(() => {});
    ctxRef.current = null;
    setIsPlaying(false);
  }, [duration, getCurrentSongPos, stopAudioNodes]);

  const handleStop = useCallback(async () => {
    playTokenRef.current += 1;
    stopAudioNodes();
    if (ctxRef.current) {
      await ctxRef.current.close().catch(() => {});
      ctxRef.current = null;
    }
    currentSongPosRef.current = 0;
    setCurrentTime(0);
    setIsPlaying(false);
  }, [stopAudioNodes]);

  // Keyboard shortcut: Space untuk Play/Pause (kecuali saat fokus di input/select/textarea/button)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code !== "Space" || e.repeat) return;
      const tag = (e.target as HTMLElement | null)?.tagName?.toLowerCase();
      if (
        tag === "input" ||
        tag === "textarea" ||
        tag === "select" ||
        tag === "button"
      ) {
        return;
      }
      e.preventDefault();
      if (isPlayingRef.current) {
        void handlePause();
      } else {
        void handlePlay();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [handlePlay, handlePause]);

  const handleSeekChange = useCallback(
    async (nextSec: number) => {
      const clamped = Math.max(0, Math.min(duration, nextSec));
      currentSongPosRef.current = clamped;
      setCurrentTime(clamped);
      if (isPlayingRef.current) {
        await startPlaybackFromOffset(clamped, rateRef.current);
      }
    },
    [duration, startPlaybackFromOffset],
  );

  const handleRateChange = useCallback(
    async (nextRate: number) => {
      const nowPos = Math.min(duration, getCurrentSongPos());
      setPlaybackRate(nextRate);
      rateRef.current = nextRate;
      currentSongPosRef.current = nowPos;
      setCurrentTime(nowPos);
      if (isPlayingRef.current) {
        await startPlaybackFromOffset(nowPos, nextRate);
      }
    },
    [duration, getCurrentSongPos, startPlaybackFromOffset],
  );

  const handlePitchChange = useCallback(
    async (next: number) => {
      const v = Math.max(PITCH_MIN, Math.min(PITCH_MAX, Math.round(next)));
      if (v === pitchRef.current) return;
      setPitchSemitones(v);
      pitchRef.current = v;
      if (isPlayingRef.current) {
        await startPlaybackFromOffset(
          Math.min(duration, getCurrentSongPos()),
          rateRef.current,
        );
      }
    },
    [duration, getCurrentSongPos, startPlaybackFromOffset],
  );

  const applyLoop = useCallback(
    async (enabled: boolean, a: number | null, b: number | null) => {
      const valid = a !== null && b !== null && b - a >= MIN_LOOP_SEC;
      const nextEnabled = enabled && valid;
      setLoopA(a);
      setLoopB(b);
      setLoopEnabled(nextEnabled);
      loopCfgRef.current = { enabled: nextEnabled, a, b };
      if (isPlayingRef.current) {
        const pos = Math.min(duration, getCurrentSongPos());
        const resumeAt =
          nextEnabled && a !== null && b !== null && pos >= b ? a : pos;
        await startPlaybackFromOffset(resumeAt, rateRef.current);
      }
    },
    [duration, getCurrentSongPos, startPlaybackFromOffset],
  );

  const handleSetLoopA = useCallback(() => {
    const pos = Number(getCurrentSongPos().toFixed(2));
    setLoopMsg(null);
    const keepB = loopB !== null && loopB - pos >= MIN_LOOP_SEC ? loopB : null;
    void applyLoop(keepB !== null, pos, keepB);
  }, [applyLoop, getCurrentSongPos, loopB]);

  const handleSetLoopB = useCallback(() => {
    const pos = Number(getCurrentSongPos().toFixed(2));
    if (loopA === null) {
      setLoopMsg("Tentukan titik A dulu.");
      return;
    }
    if (pos - loopA < MIN_LOOP_SEC) {
      setLoopMsg("Titik B harus setelah titik A (minimal 0,5 detik).");
      return;
    }
    setLoopMsg(null);
    void applyLoop(true, loopA, pos);
  }, [applyLoop, getCurrentSongPos, loopA]);

  const handleLoopBars = useCallback(
    (bars: number) => {
      if (loopA === null) {
        setLoopMsg("Tentukan titik A dulu.");
        return;
      }
      const beatSec = 60 / Math.max(40, Math.min(240, bpmRef.current || 120));
      const b = Number(
        Math.min(duration, loopA + bars * 4 * beatSec).toFixed(2),
      );
      if (b - loopA < MIN_LOOP_SEC) {
        setLoopMsg("Titik A terlalu dekat dengan akhir lagu.");
        return;
      }
      setLoopMsg(null);
      void applyLoop(true, loopA, b);
    },
    [applyLoop, duration, loopA],
  );

  const handleSnapLoopToBeat = useCallback(() => {
    if (loopA === null || loopB === null) {
      setLoopMsg("Tentukan titik A dan B dulu.");
      return;
    }
    const beatSec = 60 / Math.max(40, Math.min(240, bpmRef.current || 120));
    const off = beatOffsetRef.current || 0;
    const snap = (t: number) =>
      Number(
        Math.max(0, off + Math.round((t - off) / beatSec) * beatSec).toFixed(3),
      );
    const a = snap(loopA);
    const b = Math.min(duration, snap(loopB));
    if (b - a < MIN_LOOP_SEC) {
      setLoopMsg("Setelah snap, loop terlalu pendek. Perlebar titik A-B.");
      return;
    }
    setLoopMsg(null);
    void applyLoop(true, a, b);
  }, [applyLoop, duration, loopA, loopB]);

  const applyBuiltinPreset = useCallback((p: BuiltinPreset) => {
    setTracks((prev) => {
      const next = { ...prev };
      for (const k of ALL_STEMS) {
        next[k] = {
          ...prev[k],
          muted: p.muted?.includes(k) ?? false,
          solo: p.solo?.includes(k) ?? false,
        };
      }
      return next;
    });
  }, []);

  const handleSaveUserPreset = useCallback(() => {
    const name = presetName.trim().slice(0, 40);
    if (!name) return;
    const snapshot: UserPreset = {
      name,
      masterStemsVolume: masterStemsVolRef.current,
      tracks: JSON.parse(
        JSON.stringify(tracksRef.current),
      ) as UserPreset["tracks"],
    };
    const exists = userPresets.some((p) => p.name === name);
    if (!exists && userPresets.length >= MAX_USER_PRESETS) {
      setPresetMsg(
        `Maksimal ${MAX_USER_PRESETS} preset. Hapus salah satu dulu atau timpa nama yang ada.`,
      );
      return;
    }
    setUserPresets((prev) =>
      prev.some((p) => p.name === name)
        ? prev.map((p) => (p.name === name ? snapshot : p))
        : [...prev, snapshot],
    );
    setPresetMsg(
      exists ? `Preset "${name}" diperbarui.` : `Preset "${name}" disimpan.`,
    );
    setPresetName("");
  }, [presetName, userPresets]);

  const handleUpdateUserPreset = useCallback((name: string) => {
    const snapshot: UserPreset = {
      name,
      masterStemsVolume: masterStemsVolRef.current,
      tracks: JSON.parse(
        JSON.stringify(tracksRef.current),
      ) as UserPreset["tracks"],
    };
    setUserPresets((prev) => prev.map((p) => (p.name === name ? snapshot : p)));
    setPresetMsg(`Preset "${name}" diperbarui dengan setelan mixer sekarang.`);
  }, []);

  const handleApplyUserPreset = useCallback((p: UserPreset) => {
    const base = createInitialTracks();
    for (const k of ALL_STEMS) {
      const t = p.tracks[k];
      if (t) base[k] = { ...t };
    }
    setTracks(base);
    setMasterStemsVolume(p.masterStemsVolume);
    masterStemsVolRef.current = p.masterStemsVolume;
  }, []);

  const handleDeleteUserPreset = useCallback((name: string) => {
    setUserPresets((prev) => prev.filter((p) => p.name !== name));
  }, []);

  const handleDetectKey = useCallback(
    async (force: boolean) => {
      if (!serverConnected) {
        setKeyMsg("Deteksi key membutuhkan koneksi ke PC server.");
        return;
      }
      setKeyLoading(true);
      setKeyMsg(null);
      try {
        const res = await fetch(
          `${apiUrl}/stem-library/${jobId}/key?force=${force}`,
          { method: "POST" },
        );
        if (!res.ok) {
          const data = await res.json().catch(() => ({}));
          throw new Error(data.detail || "Gagal mendeteksi key.");
        }
        const data: { key?: KeyInfo | null } = await res.json();
        if (data.key) setKeyInfo(data.key);
      } catch (err) {
        setKeyMsg(err instanceof Error ? err.message : "Gagal mendeteksi key.");
      } finally {
        setKeyLoading(false);
      }
    },
    [apiUrl, jobId, serverConnected],
  );

  const applyLyricsResponse = useCallback((data: LyricsResponse) => {
    if (data.status === "ready") {
      setLyricLines(Array.isArray(data.lines) ? data.lines : []);
      setLyricsLangUsed(data.language ?? "auto");
      setLyricsStatus("ready");
      setLyricsMsg(null);
    } else if (data.status === "processing") {
      setLyricsStatus("processing");
      if (typeof data.progress === "number") setLyricsProgress(data.progress);
      if (data.message) setLyricsProgressMsg(data.message);
    } else if (data.status === "error") {
      setLyricsStatus("error");
      setLyricsMsg(data.error ?? "Transkripsi lirik gagal.");
    } else {
      setLyricsStatus("none");
    }
  }, []);

  const handleGenerateLyrics = useCallback(
    async (force: boolean) => {
      if (!serverConnected) {
        setLyricsMsg("Generate lirik AI membutuhkan koneksi ke PC server.");
        return;
      }
      setLyricsStatus("processing");
      setLyricsProgress(1);
      setLyricsProgressMsg("Memulai transkripsi lirik...");
      setLyricsMsg(null);
      try {
        const res = await fetch(
          `${apiUrl}/stem-library/${jobId}/lyrics?language=${lyricsLangChoice}&force=${force}`,
          { method: "POST" },
        );
        if (!res.ok) {
          const data = await res.json().catch(() => ({}));
          throw new Error(data.detail || "Gagal memulai transkripsi lirik.");
        }
        applyLyricsResponse(await res.json());
      } catch (err) {
        setLyricsStatus("error");
        setLyricsMsg(
          err instanceof Error
            ? err.message
            : "Gagal memulai transkripsi lirik.",
        );
      }
    },
    [apiUrl, applyLyricsResponse, jobId, lyricsLangChoice, serverConnected],
  );

  const handleCancelLyrics = useCallback(async () => {
    await fetch(`${apiUrl}/stem-library/${jobId}/lyrics/cancel`, {
      method: "POST",
    }).catch(() => {});
    setLyricsStatus("none");
  }, [apiUrl, jobId]);

  const applyBpmValue = useCallback(
    (nextBpmVal: number) => {
      if (!Number.isFinite(nextBpmVal)) return;
      const clampedBpm = Number(
        Math.max(40, Math.min(240, nextBpmVal)).toFixed(2),
      );
      const oldBeatSec =
        60 / Math.max(40, Math.min(240, bpmRef.current || 120));
      const oldOffset = beatOffsetRef.current || 0;
      const pivotSong = Math.max(getCurrentSongPos(), gateRef.current ?? 0);
      const pivotBeatTime =
        oldOffset +
        Math.round((pivotSong - oldOffset) / oldBeatSec) * oldBeatSec;
      const newBeatSec = 60 / clampedBpm;
      const newOffset = Number(mod(pivotBeatTime, newBeatSec).toFixed(3));

      setBpm(clampedBpm);
      bpmRef.current = clampedBpm;
      setBeatOffsetSec(newOffset);
      beatOffsetRef.current = newOffset;
      if (isPlayingRef.current) {
        resetAndRunMetronomeFromSongTime(getCurrentSongPos());
      }
      onSyncRef.current?.(jobId, clampedBpm, newOffset);
    },
    [getCurrentSongPos, jobId, resetAndRunMetronomeFromSongTime],
  );

  const handleTapTempo = useCallback(() => {
    const now = performance.now();
    const recent = tapTimesRef.current.filter((t) => now - t < 2500);
    recent.push(now);
    tapTimesRef.current = recent;

    if (recent.length >= 2) {
      const intervals: number[] = [];
      for (let i = 1; i < recent.length; i++) {
        intervals.push(recent[i] - recent[i - 1]);
      }
      const avgMs = intervals.reduce((a, b) => a + b, 0) / intervals.length;
      const tappedBpm = Number((60000 / avgMs).toFixed(1));
      if (tappedBpm >= 40 && tappedBpm <= 240) {
        applyBpmValue(tappedBpm);
      }
    }
  }, [applyBpmValue]);

  const handleAlignBeatNow = useCallback(() => {
    const activePos = getCurrentSongPos();
    const safeBpm = Math.max(40, Math.min(240, bpmRef.current || 120));
    const beatSec = 60 / safeBpm;
    const snapped = snapToOnset(
      onsetRef.current,
      activePos - Math.min(0.22, beatSec * 0.45),
      activePos + Math.min(0.08, beatSec * 0.2),
    );
    const anchorSec = snapped ?? activePos;
    const phaseSec = Number(mod(anchorSec, beatSec).toFixed(3));
    setBeatOffsetSec(phaseSec);
    beatOffsetRef.current = phaseSec;
    if (isPlayingRef.current) {
      resetAndRunMetronomeFromSongTime(activePos);
    }
    onSyncRef.current?.(jobId, safeBpm, phaseSec);
  }, [getCurrentSongPos, jobId, resetAndRunMetronomeFromSongTime]);

  const handleBeatOffsetChange = useCallback(
    (nextOffset: number) => {
      if (!Number.isFinite(nextOffset)) return;
      const rounded = Number(nextOffset.toFixed(3));
      setBeatOffsetSec(rounded);
      beatOffsetRef.current = rounded;
      if (isPlayingRef.current) {
        resetAndRunMetronomeFromSongTime(getCurrentSongPos());
      }
      onSyncRef.current?.(jobId, bpmRef.current, rounded);
    },
    [getCurrentSongPos, jobId, resetAndRunMetronomeFromSongTime],
  );

  const handleNudgeBeatMs = useCallback(
    (deltaMs: number) => {
      const next = Number(
        Math.max(-2, Math.min(2, beatOffsetRef.current + deltaMs / 1000)).toFixed(
          3,
        ),
      );
      handleBeatOffsetChange(next);
    },
    [handleBeatOffsetChange],
  );

  const handleResetBpm = useCallback(() => {
    setBpm(initialBpm);
    bpmRef.current = initialBpm;
    setBeatOffsetSec(initialBeatOffset);
    beatOffsetRef.current = initialBeatOffset;
    if (isPlayingRef.current) {
      resetAndRunMetronomeFromSongTime(getCurrentSongPos());
    }
    onSyncRef.current?.(jobId, initialBpm, initialBeatOffset);
  }, [
    getCurrentSongPos,
    initialBeatOffset,
    initialBpm,
    jobId,
    resetAndRunMetronomeFromSongTime,
  ]);

  const updateGate = useCallback(
    (enabled: boolean, custom: number | null) => {
      setGateEnabled(enabled);
      setCustomStart(custom);
      gateRef.current = enabled ? (custom ?? musicStartAuto) : null;
      if (isPlayingRef.current) {
        resetAndRunMetronomeFromSongTime(getCurrentSongPos());
      }
    },
    [getCurrentSongPos, musicStartAuto, resetAndRunMetronomeFromSongTime],
  );

  const applyAnalysis = useCallback(
    (nextBpm: number, nextOffset: number) => {
      setBpm(nextBpm);
      bpmRef.current = nextBpm;
      setBeatOffsetSec(nextOffset);
      beatOffsetRef.current = nextOffset;
      if (isPlayingRef.current) {
        resetAndRunMetronomeFromSongTime(getCurrentSongPos());
      }
      onSyncRef.current?.(jobId, nextBpm, nextOffset);
    },
    [getCurrentSongPos, jobId, resetAndRunMetronomeFromSongTime],
  );

  const handleReanalyze = useCallback(async () => {
    if (!serverConnected) {
      setAnalyzeMsg("Analisis ulang beat membutuhkan koneksi ke PC server.");
      return;
    }
    setAnalyzing(true);
    setAnalyzeMsg(null);
    try {
      const res = await fetch(`${apiUrl}/stem-library/${jobId}/reanalyze`, {
        method: "POST",
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.detail || "Gagal menganalisis ulang beat.");
      }
      const data: {
        item?: { detected_bpm?: number; beat_offset_sec?: number };
      } = await res.json();
      if (
        typeof data.item?.detected_bpm === "number" &&
        typeof data.item?.beat_offset_sec === "number"
      ) {
        applyAnalysis(data.item.detected_bpm, data.item.beat_offset_sec);
        setAnalyzeMsg(
          `Terdeteksi ${data.item.detected_bpm.toFixed(2)} BPM • offset ${data.item.beat_offset_sec.toFixed(3)}s`,
        );
      }
    } catch (err) {
      setAnalyzeMsg(
        err instanceof Error ? err.message : "Gagal menganalisis ulang beat.",
      );
    } finally {
      setAnalyzing(false);
    }
  }, [apiUrl, applyAnalysis, jobId, serverConnected]);

  useEffect(() => {
    if (autoAnalyzedRef.current === jobId) return;
    autoAnalyzedRef.current = jobId;
    if (!serverConnected) return;
    let cancelled = false;

    (async () => {
      try {
        const res = await fetch(
          `${apiUrl}/stem-library/${jobId}/reanalyze?only_if_outdated=true`,
          { method: "POST" },
        );
        if (!res.ok || cancelled) return;
        const data: {
          skipped?: boolean;
          item?: { detected_bpm?: number; beat_offset_sec?: number };
        } = await res.json();
        if (
          !data.skipped &&
          typeof data.item?.detected_bpm === "number" &&
          typeof data.item?.beat_offset_sec === "number"
        ) {
          applyAnalysis(data.item.detected_bpm, data.item.beat_offset_sec);
          setAnalyzeMsg(
            "Sinkron beat lagu ini diperbarui otomatis (lebih akurat).",
          );
        }
      } catch {
        // Abaikan
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [apiUrl, jobId, serverConnected, applyAnalysis]);

  useEffect(() => {
    let cancelled = false;
    void Promise.resolve().then(() => {
      if (cancelled) return;
      const cachedKey = loadOfflineKey(jobId);
      if (cachedKey) {
        setKeyInfo(cachedKey);
      }
      const cachedLyrics = loadOfflineLyrics(jobId);
      if (cachedLyrics) {
        applyLyricsResponse(cachedLyrics);
      }
    });

    if (!serverConnected) {
      return () => {
        cancelled = true;
      };
    }

    fetch(`${apiUrl}/stem-library/${jobId}/key`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { key?: KeyInfo | null } | null) => {
        if (!cancelled && data?.key) setKeyInfo(data.key);
      })
      .catch(() => {});
    fetch(`${apiUrl}/stem-library/${jobId}/lyrics`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data: LyricsResponse | null) => {
        if (!cancelled && data) applyLyricsResponse(data);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [apiUrl, jobId, serverConnected, applyLyricsResponse]);

  // SSE stream untuk progres transkripsi lirik (tanpa polling!)
  useEffect(() => {
    if (lyricsStatus !== "processing") return;
    return subscribeLyricsEvents(apiUrl, jobId, applyLyricsResponse);
  }, [lyricsStatus, apiUrl, jobId, applyLyricsResponse]);

  const handleResetAll = useCallback(async () => {
    setTracks(createInitialTracks());
    setMasterStemsVolume(1);
    masterStemsVolRef.current = 1;
    setBpm(initialBpm);
    bpmRef.current = initialBpm;
    setBeatOffsetSec(initialBeatOffset);
    beatOffsetRef.current = initialBeatOffset;
    setMetroVolume(0.5);
    setMetroPan(0);
    setMetroEnabled(false);
    setGateEnabled(true);
    setCustomStart(null);
    setPlaybackRate(1);
    rateRef.current = 1;
    setPitchSemitones(0);
    pitchRef.current = 0;
    setLoopEnabled(false);
    setLoopA(null);
    setLoopB(null);
    loopCfgRef.current = { enabled: false, a: null, b: null };
    setLoopMsg(null);
    await handleStop();
  }, [handleStop, initialBeatOffset, initialBpm]);

  useEffect(() => {
    return () => {
      stopAudioNodes();
      ctxRef.current?.close().catch(() => {});
    };
  }, [stopAudioNodes]);

  const handleDownloadMix = useCallback(async () => {
    if (duration <= 0) return;
    setExporting(true);
    try {
      const sampleRate = 44100;
      const totalSamples = Math.ceil(duration * sampleRate);
      const offlineCtx = new OfflineAudioContext(2, totalSamples, sampleRate);
      const currentTracks = tracksRef.current;
      const hasSolo = stems.some((s) => currentTracks[s]?.solo);

      const offlineMasterStems = offlineCtx.createGain();
      offlineMasterStems.gain.value = masterStemsVolRef.current;
      const offlinePitch =
        pitchRef.current !== 0
          ? await createPitchNode(offlineCtx, pitchRef.current)
          : null;
      if (offlinePitch) {
        offlineMasterStems.connect(offlinePitch.node);
        offlinePitch.node.connect(offlineCtx.destination);
      } else {
        offlineMasterStems.connect(offlineCtx.destination);
        if (pitchRef.current !== 0) {
          setPitchNotice(
            "Export dirender tanpa pitch shift (AudioWorklet tidak tersedia).",
          );
        }
      }

      for (const s of stems) {
        const buf = buffers[s];
        if (!buf) continue;
        const ctrl = currentTracks[s] ?? DEFAULT_TRACK;
        const audible = !ctrl.muted && (!hasSolo || ctrl.solo);

        const src = offlineCtx.createBufferSource();
        src.buffer = buf;

        const gain = offlineCtx.createGain();
        gain.gain.value = audible ? ctrl.volume : 0;

        const panner = offlineCtx.createStereoPanner();
        panner.pan.value = ctrl.pan;

        src.connect(gain);
        gain.connect(panner);
        panner.connect(offlineMasterStems);
        src.start(0);
      }

      if (metroRef.current.enabled && metroRef.current.volume > 0) {
        const metroBus = offlineCtx.createDelay(0.5);
        metroBus.delayTime.value = offlinePitch
          ? offlinePitch.latencySamples / sampleRate
          : 0;
        metroBus.connect(offlineCtx.destination);
        const safeBpm = Math.max(40, Math.min(240, bpmRef.current || 120));
        const secondsPerBeat = 60 / safeBpm;
        const offset = beatOffsetRef.current || 0;
        const gate = gateRef.current;
        const startIdx =
          gate === null
            ? Number.NEGATIVE_INFINITY
            : Math.ceil(
                (gate - offset) / secondsPerBeat - GATE_TOLERANCE_BEATS,
              );
        const firstStep = Math.max(
          Math.ceil((0 - offset) / secondsPerBeat),
          startIdx,
        );

        for (let step = firstStep; ; step++) {
          const t = offset + step * secondsPerBeat;
          if (t >= duration) break;
          if (t < 0) continue;

          const rel = gate === null ? step : step - startIdx;
          const isDownbeat = mod(rel, 4) === 0;
          const osc = offlineCtx.createOscillator();
          const g = offlineCtx.createGain();
          const p = offlineCtx.createStereoPanner();

          osc.type = "triangle";
          osc.frequency.setValueAtTime(isDownbeat ? 1100 : 780, t);

          g.gain.setValueAtTime(0.0001, t);
          g.gain.exponentialRampToValueAtTime(
            metroRef.current.volume,
            t + 0.002,
          );
          g.gain.exponentialRampToValueAtTime(
            0.0001,
            Math.min(duration, t + 0.04),
          );

          p.pan.value = metroRef.current.pan;

          osc.connect(g);
          g.connect(p);
          p.connect(metroBus);

          osc.start(t);
          osc.stop(Math.min(duration, t + 0.045));
        }
      }

      const rendered = await offlineCtx.startRendering();
      const wavBlob = audioBufferToWavBlob(rendered);
      const url = URL.createObjectURL(wavBlob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `mixed_${jobId.slice(0, 8)}.wav`;
      a.click();
      URL.revokeObjectURL(url);
    } finally {
      setExporting(false);
    }
  }, [buffers, duration, jobId, stems]);

  const updateTrack = useCallback(
    (stem: StemName, patch: Partial<TrackControl>) => {
      setTracks((prev) => ({
        ...prev,
        [stem]: { ...prev[stem], ...patch },
      }));
    },
    [],
  );

  const handleToggleLoop = useCallback(
    (enabled: boolean) => {
      void applyLoop(enabled, loopA, loopB);
    },
    [applyLoop, loopA, loopB],
  );

  const handleClearLoop = useCallback(() => {
    void applyLoop(false, null, null);
  }, [applyLoop]);

  const handleToggleGate = useCallback(
    (enabled: boolean) => {
      updateGate(enabled, customStart);
    },
    [customStart, updateGate],
  );

  const handleSetGateAtCurrentPos = useCallback(() => {
    updateGate(true, Number(getCurrentSongPos().toFixed(3)));
  }, [getCurrentSongPos, updateGate]);

  const handleResetGateToAuto = useCallback(() => {
    updateGate(gateEnabled, null);
  }, [gateEnabled, updateGate]);

  if (loadingStems) {
    const total = Math.max(1, loadProgress.total);
    const pct = Math.min(100, Math.round((loadProgress.completed / total) * 100));
    return (
      <div className="rounded-xl border border-zinc-800 bg-zinc-950 p-4 space-y-2.5">
        <div className="flex items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-2 text-zinc-200 font-medium">
            <span className="inline-block h-3.5 w-3.5 rounded-full border-2 border-emerald-400 border-t-transparent animate-spin" />
            <span>
              {loadProgress.isOffline
                ? "Memuat audio stem dari penyimpanan lokal..."
                : "Mengunduh & menyiapkan audio stem..."}
            </span>
          </div>
          <span className="font-mono text-emerald-400">
            {loadProgress.completed}/{total} ({pct}%)
          </span>
        </div>
        <div className="h-2 w-full overflow-hidden rounded-full bg-zinc-800">
          <div
            className="h-full rounded-full bg-emerald-500 transition-all duration-200"
            style={{ width: `${Math.max(6, pct)}%` }}
          />
        </div>
        <p className="text-[11px] font-mono text-zinc-400">
          {loadProgress.phase === "decoding" ? "Mendekode" : "Membaca"} stem:{" "}
          {loadProgress.currentStem ?? "..."} • Menyiapkan Mixer
        </p>
      </div>
    );
  }

  if (loadError) {
    return (
      <p className="rounded-lg bg-red-950/60 border border-red-800 p-3 text-sm text-red-300">
        {loadError}
      </p>
    );
  }

  return (
    <div className="space-y-5">
      <MixerTransport
        isPlaying={isPlaying}
        playbackRate={playbackRate}
        exporting={exporting}
        onPlay={handlePlay}
        onPause={handlePause}
        onStop={handleStop}
        onResetAll={handleResetAll}
        onRateChange={handleRateChange}
        onDownloadMix={handleDownloadMix}
      />

      <TimelineBar
        currentTime={currentTime}
        duration={duration}
        loopEnabled={loopEnabled}
        loopA={loopA}
        loopB={loopB}
        onSeekChange={handleSeekChange}
      />

      <LoopPanel
        loopEnabled={loopEnabled}
        loopA={loopA}
        loopB={loopB}
        loopMsg={loopMsg}
        onToggleLoop={handleToggleLoop}
        onSetLoopA={handleSetLoopA}
        onSetLoopB={handleSetLoopB}
        onClearLoop={handleClearLoop}
        onLoopBars={handleLoopBars}
        onSnapLoopToBeat={handleSnapLoopToBeat}
      />

      <KaraokeLyricsPanel
        currentTime={lyricsStatus === "ready" ? currentTime : 0}
        lyricLines={lyricLines}
        lyricsStatus={lyricsStatus}
        lyricsProgress={lyricsProgress}
        lyricsProgressMsg={lyricsProgressMsg}
        lyricsMsg={lyricsMsg}
        lyricsLangChoice={lyricsLangChoice}
        lyricsLangUsed={lyricsLangUsed}
        onLangChange={setLyricsLangChoice}
        onGenerateLyrics={handleGenerateLyrics}
        onCancelLyrics={handleCancelLyrics}
        onSeekTo={handleSeekChange}
      />

      <MetronomeSyncPanel
        beatFlash={beatFlash}
        initialBpm={initialBpm}
        initialBeatOffset={initialBeatOffset}
        bpm={bpm}
        beatOffsetSec={beatOffsetSec}
        metroVolume={metroVolume}
        metroPan={metroPan}
        metroEnabled={metroEnabled}
        gateEnabled={gateEnabled}
        customStart={customStart}
        musicStartAuto={musicStartAuto}
        analyzing={analyzing}
        analyzeMsg={analyzeMsg}
        onApplyBpm={applyBpmValue}
        onTapTempo={handleTapTempo}
        onAlignBeatNow={handleAlignBeatNow}
        onNudgeBeatMs={handleNudgeBeatMs}
        onBeatOffsetChange={handleBeatOffsetChange}
        onResetBpm={handleResetBpm}
        onMetroEnabledChange={setMetroEnabled}
        onMetroVolumeChange={setMetroVolume}
        onMetroPanChange={setMetroPan}
        onToggleGate={handleToggleGate}
        onSetGateAtCurrentPos={handleSetGateAtCurrentPos}
        onResetGateToAuto={handleResetGateToAuto}
        onReanalyze={handleReanalyze}
      />

      <PresetPanel
        userPresets={userPresets}
        presetName={presetName}
        presetMsg={presetMsg}
        onPresetNameChange={setPresetName}
        onApplyBuiltin={applyBuiltinPreset}
        onSaveUserPreset={handleSaveUserPreset}
        onApplyUserPreset={handleApplyUserPreset}
        onUpdateUserPreset={handleUpdateUserPreset}
        onDeleteUserPreset={handleDeleteUserPreset}
      />

      <PitchKeyPanel
        pitchSemitones={pitchSemitones}
        pitchNotice={pitchNotice}
        keyInfo={keyInfo}
        keyLoading={keyLoading}
        keyMsg={keyMsg}
        onPitchChange={handlePitchChange}
        onDetectKey={handleDetectKey}
      />

      <ChannelStripGrid
        stems={stems}
        tracks={tracks}
        masterStemsVolume={masterStemsVolume}
        onMasterVolumeChange={setMasterStemsVolume}
        onUpdateTrack={updateTrack}
      />
    </div>
  );
}

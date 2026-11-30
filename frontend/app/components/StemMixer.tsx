"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

type StemName = "drums" | "bass" | "guitar" | "piano" | "other" | "vocals";

type TrackControl = {
  volume: number;
  pan: number;
  muted: boolean;
  solo: boolean;
};

const STEM_LABELS: Record<StemName, string> = {
  drums: "Drum",
  bass: "Bass",
  guitar: "Gitar",
  piano: "Keyboard / Piano",
  other: "Instrumen Lain",
  vocals: "Vokal",
};

const DEFAULT_TRACK: TrackControl = {
  volume: 1,
  pan: 0,
  muted: false,
  solo: false,
};

const PLAYBACK_RATES = [0.5, 0.75, 1, 1.25, 1.5, 2];
// Batas maksimum volume metronome (10 = 1000%). Naikkan lagi jika masih kurang keras.
const METRO_MAX_VOLUME = 10;

function formatTime(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return "00:00";
  const totalSec = Math.floor(sec);
  const mins = Math.floor(totalSec / 60);
  const remSec = totalSec % 60;
  return `${String(mins).padStart(2, "0")}:${String(remSec).padStart(2, "0")}`;
}

function createInitialTracks(): Record<StemName, TrackControl> {
  return {
    drums: { ...DEFAULT_TRACK },
    bass: { ...DEFAULT_TRACK },
    guitar: { ...DEFAULT_TRACK },
    piano: { ...DEFAULT_TRACK },
    other: { ...DEFAULT_TRACK },
    vocals: { ...DEFAULT_TRACK },
  };
}

// ===== Konstanta & tipe untuk fitur: Loop A-B, Preset, Pitch/Key, Lirik Karaoke =====
const ALL_STEMS: StemName[] = [
  "drums",
  "bass",
  "guitar",
  "piano",
  "other",
  "vocals",
];
const MIN_LOOP_SEC = 0.5;
const PITCH_MIN = -6;
const PITCH_MAX = 6;
const MAX_USER_PRESETS = 12;
// Jendela pitch shifter (dalam sampel). Latensi rata-rata = setengah jendela.
const PITCH_WINDOW = 2048;
const PITCH_LATENCY_SAMPLES = PITCH_WINDOW / 2;

export type UserPreset = {
  name: string;
  masterStemsVolume: number;
  tracks: Partial<Record<StemName, TrackControl>>;
};

type BuiltinPreset = {
  id: string;
  label: string;
  muted?: StemName[];
  solo?: StemName[];
};

const BUILTIN_PRESETS: BuiltinPreset[] = [
  { id: "all", label: "Semua Stem" },
  { id: "no-drums", label: "Minus Drum", muted: ["drums"] },
  { id: "no-bass", label: "Minus Bass", muted: ["bass"] },
  { id: "no-guitar", label: "Minus Gitar", muted: ["guitar"] },
  { id: "no-piano", label: "Minus Piano", muted: ["piano"] },
  { id: "karaoke", label: "Karaoke (Tanpa Vokal)", muted: ["vocals"] },
  { id: "vocals-only", label: "Vokal Saja", solo: ["vocals"] },
  { id: "rhythm", label: "Ritme (Drum + Bass)", solo: ["drums", "bass"] },
];

type KeyInfo = {
  tonic_index: number;
  mode: "major" | "minor";
  confidence?: number;
};

type LyricWord = { start: number; end: number; text: string };
type LyricLine = { start: number; end: number; words: LyricWord[] };
type LyricsResponse = {
  status: "none" | "processing" | "ready" | "error";
  lines?: LyricLine[];
  language?: string;
  error?: string;
};

type LoopRuntime = { active: boolean; a: number; b: number };

const NOTE_NAMES = [
  "C",
  "C♯",
  "D",
  "E♭",
  "E",
  "F",
  "F♯",
  "G",
  "A♭",
  "A",
  "B♭",
  "B",
];

function readUserPresets(raw: unknown): UserPreset[] {
  if (!Array.isArray(raw)) return [];
  const out: UserPreset[] = [];
  for (const p of raw.slice(0, MAX_USER_PRESETS)) {
    if (!p || typeof p !== "object") continue;
    const obj = p as Partial<UserPreset>;
    const name =
      typeof obj.name === "string" ? obj.name.trim().slice(0, 40) : "";
    if (!name) continue;
    const tracks: Partial<Record<StemName, TrackControl>> = {};
    for (const k of ALL_STEMS) {
      const t = obj.tracks?.[k];
      if (t) {
        tracks[k] = {
          volume: clampNum(t.volume, 0, 1.5, 1),
          pan: clampNum(t.pan, -1, 1, 0),
          muted: Boolean(t.muted),
          solo: Boolean(t.solo),
        };
      }
    }
    out.push({
      name,
      masterStemsVolume: clampNum(obj.masterStemsVolume, 0, 1.5, 1),
      tracks,
    });
  }
  return out;
}

// Setelan mixer yang disimpan ke stem_library.json (per lagu)
export type MixerSettings = {
  masterStemsVolume: number;
  tracks: Partial<Record<StemName, TrackControl>>;
  playbackRate: number;
  metroEnabled: boolean;
  metroVolume: number;
  metroPan: number;
  gateEnabled: boolean;
  customStart: number | null;
  // Fitur baru (opsional agar setelan lama di library tetap valid)
  pitchSemitones?: number;
  loopEnabled?: boolean;
  loopA?: number | null;
  loopB?: number | null;
  userPresets?: UserPreset[];
};

function clampNum(v: unknown, lo: number, hi: number, d: number): number {
  return typeof v === "number" && Number.isFinite(v)
    ? Math.min(hi, Math.max(lo, v))
    : d;
}

function readSettings(s?: Partial<MixerSettings> | null) {
  const tracks = createInitialTracks();
  for (const k of Object.keys(tracks) as StemName[]) {
    const t = s?.tracks?.[k];
    if (t) {
      tracks[k] = {
        volume: clampNum(t.volume, 0, 1.5, 1),
        pan: clampNum(t.pan, -1, 1, 0),
        muted: Boolean(t.muted),
        solo: Boolean(t.solo),
      };
    }
  }
  return {
    masterStemsVolume: clampNum(s?.masterStemsVolume, 0, 1.5, 1),
    tracks,
    playbackRate: PLAYBACK_RATES.includes(s?.playbackRate as number)
      ? (s?.playbackRate as number)
      : 1,
    metroEnabled: Boolean(s?.metroEnabled),
    metroVolume: clampNum(s?.metroVolume, 0, METRO_MAX_VOLUME, 0.5),
    metroPan: clampNum(s?.metroPan, -1, 1, 0),
    gateEnabled: s?.gateEnabled ?? true,
    customStart:
      typeof s?.customStart === "number" && Number.isFinite(s.customStart)
        ? s.customStart
        : null,
    pitchSemitones: Math.round(
      clampNum(s?.pitchSemitones, PITCH_MIN, PITCH_MAX, 0),
    ),
    loopEnabled: Boolean(s?.loopEnabled),
    loopA:
      typeof s?.loopA === "number" && Number.isFinite(s.loopA) ? s.loopA : null,
    loopB:
      typeof s?.loopB === "number" && Number.isFinite(s.loopB) ? s.loopB : null,
    userPresets: readUserPresets(s?.userPresets),
  };
}

const ONSET_HOP = 256;
// Toleransi: klik pertama boleh sedikit mendahului bunyi pertama lagu (dalam satuan ketukan)
const GATE_TOLERANCE_BEATS = 0.12;

type OnsetData = { env: Float32Array; hopSec: number; peak: number };

function mod(n: number, m: number): number {
  return ((n % m) + m) % m;
}

// Deteksi detik pertama lagu benar-benar berbunyi (melewati hening / intro kosong)
function detectMusicStartSec(buffers: AudioBuffer[]): number {
  if (buffers.length === 0) return 0;
  const sr = buffers[0].sampleRate;
  const block = Math.max(1, Math.floor(sr * 0.02));
  const maxLen = Math.max(...buffers.map((b) => b.length));
  const nBlocks = Math.floor(maxLen / block);
  if (nBlocks <= 0) return 0;

  const power = new Float64Array(nBlocks);
  for (const buf of buffers) {
    const ch = buf.getChannelData(0);
    for (let b = 0; b < nBlocks; b++) {
      const s = b * block;
      const e = Math.min(ch.length, s + block);
      let sum = 0;
      let cnt = 0;
      for (let i = s; i < e; i += 4) {
        sum += ch[i] * ch[i];
        cnt++;
      }
      if (cnt > 0) power[b] += sum / cnt;
    }
  }

  const rms = Array.from(power, (p) => Math.sqrt(p));
  const sorted = [...rms].sort((a, b) => a - b);
  const p95 = sorted[Math.floor(sorted.length * 0.95)] ?? 0;
  const threshold = Math.max(0.0015, p95 * 0.03);
  for (let b = 0; b < rms.length; b++) {
    if (rms[b] >= threshold) return (b * block) / sr;
  }
  return 0;
}

// Envelope onset sederhana (kenaikan energi) dari stem drum untuk "snap" ke hentakan asli
function computeOnsetEnvelope(buffer: AudioBuffer): OnsetData {
  const ch = buffer.getChannelData(0);
  const n = Math.floor(ch.length / ONSET_HOP);
  const energy = new Float32Array(n);
  for (let f = 0; f < n; f++) {
    let sum = 0;
    const s = f * ONSET_HOP;
    for (let i = s; i < s + ONSET_HOP; i++) sum += ch[i] * ch[i];
    energy[f] = Math.sqrt(sum / ONSET_HOP);
  }
  const env = new Float32Array(n);
  for (let f = 1; f < n; f++) env[f] = Math.max(0, energy[f] - energy[f - 1]);
  const sorted = Float32Array.from(env).sort();
  const peak = sorted[Math.floor(sorted.length * 0.99)] ?? 0;
  return { env, hopSec: ONSET_HOP / buffer.sampleRate, peak };
}

function snapToOnset(
  data: OnsetData | null,
  loSec: number,
  hiSec: number,
): number | null {
  if (!data || data.env.length === 0) return null;
  const lo = Math.max(0, Math.floor(loSec / data.hopSec));
  const hi = Math.min(data.env.length - 1, Math.ceil(hiSec / data.hopSec));
  let best = -1;
  let bestVal = 0;
  for (let i = lo; i <= hi; i++) {
    if (data.env[i] > bestVal) {
      bestVal = data.env[i];
      best = i;
    }
  }
  if (best < 0 || bestVal < data.peak * 0.12) return null;
  return best * data.hopSec;
}

// Waktu linear pemutaran -> posisi lagu (membungkus ke A bila loop A-B aktif)
function mapLoopPos(lin: number, loop: LoopRuntime): number {
  if (!loop.active) return lin;
  const len = loop.b - loop.a;
  if (len <= 0 || lin < loop.b - 1e-9) return lin;
  const cycles = Math.floor((lin - loop.b) / len + 1e-9);
  const pos = loop.a + (lin - loop.b - cycles * len);
  return Math.max(loop.a, Math.min(loop.b, pos));
}

function formatTimeDec(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return "00:00.0";
  const mins = Math.floor(sec / 60);
  const rem = sec - mins * 60;
  return `${String(mins).padStart(2, "0")}:${rem.toFixed(1).padStart(4, "0")}`;
}

function keyLabel(info: KeyInfo, shift: number, withRelative = true): string {
  const idx = mod(info.tonic_index + shift, 12);
  const modeLabel = info.mode === "major" ? "major" : "minor";
  const relIdx = mod(info.mode === "major" ? idx + 9 : idx + 3, 12);
  const relMode = info.mode === "major" ? "minor" : "major";
  const main = `${NOTE_NAMES[idx]} ${modeLabel}`;
  return withRelative
    ? `${main} (relatif ${NOTE_NAMES[relIdx]} ${relMode})`
    : main;
}

// Pitch shifter granular (dua tap delay yang di-crossfade) sebagai AudioWorklet.
// Dimuat lewat Blob URL sehingga tidak perlu file tambahan di folder public/.
const PITCH_WORKLET_SRC = `
class PitchShifterProc extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [{ name: "pitch", defaultValue: 1, minValue: 0.25, maxValue: 4, automationRate: "k-rate" }];
  }
  constructor() {
    super();
    this.W = ${PITCH_WINDOW};
    this.N = 8192;
    this.mask = this.N - 1;
    this.bufs = [new Float32Array(this.N), new Float32Array(this.N)];
    this.wp = 0;
    this.d = 0;
  }
  process(inputs, outputs, parameters) {
    const input = inputs[0];
    const output = outputs[0];
    if (!output || output.length === 0) return true;
    const nCh = Math.min(output.length, 2);
    const len = output[0].length;
    const r = parameters.pitch[0];
    const W = this.W;
    const N = this.N;
    const mask = this.mask;
    const bufs = this.bufs;
    const step = 1 - r;
    let wp = this.wp;
    let d = this.d;
    for (let i = 0; i < len; i++) {
      for (let c = 0; c < nCh; c++) {
        const src = input && input.length ? (input[c] || input[0]) : null;
        bufs[c][wp] = src ? src[i] : 0;
      }
      let d2 = d + W * 0.5;
      if (d2 >= W) d2 -= W;
      const s1 = Math.sin(Math.PI * (d / W));
      const s2 = Math.sin(Math.PI * (d2 / W));
      const g1 = s1 * s1;
      const g2 = s2 * s2;
      const p1 = wp - d + N;
      const p2 = wp - d2 + N;
      const i1 = Math.floor(p1);
      const i2 = Math.floor(p2);
      const f1 = p1 - i1;
      const f2 = p2 - i2;
      for (let c = 0; c < nCh; c++) {
        const b = bufs[c];
        const a1 = b[i1 & mask];
        const a2 = b[(i1 + 1) & mask];
        const c1 = b[i2 & mask];
        const c2 = b[(i2 + 1) & mask];
        output[c][i] = (a1 + (a2 - a1) * f1) * g1 + (c1 + (c2 - c1) * f2) * g2;
      }
      wp = (wp + 1) & mask;
      d += step;
      if (d < 0) d += W;
      else if (d >= W) d -= W;
    }
    this.wp = wp;
    this.d = d;
    return true;
  }
}
registerProcessor("pitch-shifter-proc", PitchShifterProc);
`;

type PitchProcLike = {
  process(
    inputs: Float32Array[][],
    outputs: Float32Array[][],
    parameters: { pitch: number[] },
  ): boolean;
};

type PitchNodeInfo = {
  node: AudioNode;
  latencySamples: number;
  mode: "worklet" | "compat";
};

// Mode kompatibilitas: DSP yang SAMA dijalankan lewat ScriptProcessorNode (di main thread).
// Dipakai saat AudioWorklet tidak tersedia, mis. aplikasi dibuka lewat http://192.168.x.x:3000
// (AudioWorklet hanya diaktifkan browser pada HTTPS atau localhost).
function createPitchCompatNode(
  ctx: BaseAudioContext,
  semitones: number,
): PitchNodeInfo | null {
  if (typeof ctx.createScriptProcessor !== "function") return null;
  try {
    const holder: { ctor: (new () => PitchProcLike) | null } = { ctor: null };
    const factory = new Function(
      "AudioWorkletProcessor",
      "registerProcessor",
      PITCH_WORKLET_SRC,
    );
    factory(class {}, (_name: string, ctor: new () => PitchProcLike) => {
      holder.ctor = ctor;
    });
    const Ctor = holder.ctor;
    if (!Ctor) return null;

    const proc = new Ctor();
    const params = { pitch: [Math.pow(2, semitones / 12)] };
    const bufferSize = 4096;
    const node = ctx.createScriptProcessor(bufferSize, 2, 2);
    node.onaudioprocess = (e: AudioProcessingEvent) => {
      const inp = e.inputBuffer;
      const out = e.outputBuffer;
      const inCh = [
        inp.getChannelData(0),
        inp.getChannelData(Math.min(1, inp.numberOfChannels - 1)),
      ];
      const outCh = [
        out.getChannelData(0),
        out.getChannelData(Math.min(1, out.numberOfChannels - 1)),
      ];
      proc.process([inCh], [outCh], params);
    };
    return {
      node,
      latencySamples: PITCH_LATENCY_SAMPLES + bufferSize,
      mode: "compat",
    };
  } catch {
    return null;
  }
}

// Mencoba AudioWorklet dulu (kualitas/latensi terbaik); bila tidak ada, pakai mode kompatibilitas.
async function createPitchNode(
  ctx: BaseAudioContext,
  semitones: number,
): Promise<PitchNodeInfo | null> {
  if (ctx.audioWorklet) {
    try {
      const url = URL.createObjectURL(
        new Blob([PITCH_WORKLET_SRC], { type: "application/javascript" }),
      );
      try {
        await ctx.audioWorklet.addModule(url);
      } finally {
        URL.revokeObjectURL(url);
      }
      const node = new AudioWorkletNode(ctx, "pitch-shifter-proc", {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [2],
        channelCount: 2,
        channelCountMode: "explicit",
      });
      const param = node.parameters.get("pitch");
      if (param) param.value = Math.pow(2, semitones / 12);
      return { node, latencySamples: PITCH_LATENCY_SAMPLES, mode: "worklet" };
    } catch {
      // lanjut ke mode kompatibilitas
    }
  }
  return createPitchCompatNode(ctx, semitones);
}

function audioBufferToWavBlob(buffer: AudioBuffer): Blob {
  const numChannels = buffer.numberOfChannels;
  const sampleRate = buffer.sampleRate;
  const format = 1;
  const bitDepth = 16;
  const numSamples = buffer.length;
  const blockAlign = (numChannels * bitDepth) / 8;
  const byteRate = sampleRate * blockAlign;
  const dataSize = numSamples * blockAlign;
  const arrayBuffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(arrayBuffer);

  const writeString = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeString(0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeString(8, "WAVE");
  writeString(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, format, true);
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitDepth, true);
  writeString(36, "data");
  view.setUint32(40, dataSize, true);

  let offset = 44;
  const channelData = Array.from({ length: numChannels }, (_, ch) =>
    buffer.getChannelData(ch),
  );
  for (let i = 0; i < numSamples; i++) {
    for (let ch = 0; ch < numChannels; ch++) {
      const sample = Math.max(-1, Math.min(1, channelData[ch][i]));
      view.setInt16(
        offset,
        sample < 0 ? sample * 0x8000 : sample * 0x7fff,
        true,
      );
      offset += 2;
    }
  }

  return new Blob([arrayBuffer], { type: "audio/wav" });
}

export default function StemMixer({
  apiUrl,
  jobId,
  stems,
  initialBpm = 120,
  initialBeatOffset = 0,
  initialSettings = null,
  onSyncChange,
  onSettingsChange,
}: {
  apiUrl: string;
  jobId: string;
  stems: StemName[];
  initialBpm?: number;
  initialBeatOffset?: number;
  initialSettings?: MixerSettings | null;
  onSyncChange?: (jobId: string, bpm: number, beatOffsetSec: number) => void;
  onSettingsChange?: (jobId: string, settings: MixerSettings) => void;
}) {
  // Nilai awal setelan dibaca sekali saat mixer dibuat (komponen di-remount lewat key=jobId)
  const [seed] = useState(() => readSettings(initialSettings));

  const [buffers, setBuffers] = useState<
    Partial<Record<StemName, AudioBuffer>>
  >({});
  const [loadingStems, setLoadingStems] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [duration, setDuration] = useState(0);
  const [currentTime, setCurrentTime] = useState(0);
  const [playbackRate, setPlaybackRate] = useState<number>(seed.playbackRate);
  const [beatFlash, setBeatFlash] = useState<"none" | "down" | "beat">("none");

  // Master volume khusus 6 stem (terpisah dari metronome)
  const [masterStemsVolume, setMasterStemsVolume] = useState<number>(
    seed.masterStemsVolume,
  );

  const [tracks, setTracks] = useState<Record<StemName, TrackControl>>(
    seed.tracks,
  );

  // Metronome + sinkronisasi fase ketukan drum (beatOffsetSec)
  const [metroEnabled, setMetroEnabled] = useState(seed.metroEnabled);
  const [bpm, setBpm] = useState<number>(initialBpm);
  const [beatOffsetSec, setBeatOffsetSec] = useState<number>(initialBeatOffset);
  const [metroVolume, setMetroVolume] = useState(seed.metroVolume);
  const [metroPan, setMetroPan] = useState(seed.metroPan);
  const [exporting, setExporting] = useState(false);

  // Metronome baru mulai saat lagu masuk (bukan dari detik 0 / saat hening)
  const [gateEnabled, setGateEnabled] = useState(seed.gateEnabled);
  const [musicStartAuto, setMusicStartAuto] = useState(0);
  const [customStart, setCustomStart] = useState<number | null>(
    seed.customStart,
  );
  const [analyzing, setAnalyzing] = useState(false);
  const [analyzeMsg, setAnalyzeMsg] = useState<string | null>(null);

  // ===== Fitur baru: Pitch/Key, Loop A-B, Preset, Lirik Karaoke =====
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
  const [lyricsMsg, setLyricsMsg] = useState<string | null>(null);
  const [lyricsLangChoice, setLyricsLangChoice] = useState("auto");
  const [lyricsLangUsed, setLyricsLangUsed] = useState("auto");

  const gateRef = useRef<number | null>(null);
  const onsetRef = useRef<OnsetData | null>(null);
  const playTokenRef = useRef<number>(0);
  const autoAnalyzedRef = useRef<string | null>(null);
  const onSyncRef = useRef(onSyncChange);

  const pitchRef = useRef<number>(seed.pitchSemitones);
  // Konfigurasi loop terbaru dari UI, dan status loop yang sedang berjalan pada pemutaran ini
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

  // ===== Auto-simpan setelan mixer terakhir ke library (stem_library.json) =====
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

  // Simpan 0,6 dtk setelah perubahan terakhir (tidak spam saat menggeser slider)
  useEffect(() => {
    const json = JSON.stringify(settingsSnapshot);
    if (json === lastSavedSettingsRef.current) return;
    const t = window.setTimeout(() => {
      lastSavedSettingsRef.current = json;
      onSettingsRef.current?.(jobId, settingsSnapshot);
    }, 600);
    return () => window.clearTimeout(t);
  }, [settingsSnapshot, jobId]);

  // Simpan sisa perubahan yang belum terkirim saat mixer ditutup / pindah tab / ganti lagu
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
        // Abaikan jika sudah selesai/terputus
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
        // Abaikan jika sudah berhenti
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

  // Hitung beat grid secara konsisten: beatTime(k) = offset + k * beatSec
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

        // Ketukan pertama yang boleh berbunyi = ketukan grid pertama saat lagu masuk
        const gate = gateRef.current;
        const startIdx =
          gate === null
            ? Number.NEGATIVE_INFINITY
            : Math.ceil(
                (gate - activeOffset) / activeBeatSec - GATE_TOLERANCE_BEATS,
              );

        // Mode loop A-B: waktu pemutaran bersifat linear, posisi lagu membungkus dari B ke A.
        // Ketukan dijadwalkan per segmen (sebelum / sesudah titik bungkus) supaya tetap sinkron.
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
            // Hitungan 1-2-3-4 dimulai dari ketukan pertama lagu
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

  // Sinkronkan nilai awal dari library saat load awal / ganti lagu tanpa me-remount mixer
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

      // Token: bila ada seek/ganti kecepatan beruntun, hanya permintaan terakhir yang boleh jalan
      // (mencegah dua AudioContext hidup bersamaan -> audio dobel & metronome terasa tidak sinkron)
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

      // Loop A-B hanya aktif bila posisi mulai berada sebelum titik B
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
      // Pastikan jam audio benar-benar berjalan sebelum mengunci titik anchor
      if (ctx.state === "suspended") {
        await ctx.resume().catch(() => {});
      }
      // Pitch shift hanya dibuat saat transpose aktif (semitone != 0)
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
            ? "Pitch shift tidak tersedia di browser ini. Lagu diputar tanpa transpose."
            : pitchNode.mode === "compat"
              ? "Mode kompatibilitas aktif (alamat bukan localhost/HTTPS): transpose tetap jalan tetapi lebih berat di CPU. Untuk hasil terbaik buka lewat http://localhost:3000."
              : null,
      );

      // Master bus khusus 6 stem (terpisah dari metronome)
      const masterStemsGain = ctx.createGain();
      masterStemsGain.gain.value = masterStemsVolRef.current;
      if (pitchNode) {
        masterStemsGain.connect(pitchNode.node);
        pitchNode.node.connect(ctx.destination);
      } else {
        masterStemsGain.connect(ctx.destination);
      }
      masterStemsGainRef.current = masterStemsGain;

      // Jalur metronome terpisah: hubungkan sekali saja
      const metroGain = ctx.createGain();
      metroGain.gain.value = metroRef.current.enabled
        ? metroRef.current.volume
        : 0;
      const metroPanner = ctx.createStereoPanner();
      metroPanner.pan.value = metroRef.current.pan;
      metroGain.connect(metroPanner);
      if (pitchNode) {
        // Samakan latensi pitch shifter agar klik metronome tetap pas dengan lagu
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
      setLoadError(null);
      let tempCtx: AudioContext | null = null;

      try {
        tempCtx = new AudioContext();
        const loaded: Partial<Record<StemName, AudioBuffer>> = {};
        let maxDur = 0;

        for (const s of stems) {
          const res = await fetch(`${apiUrl}/stem/${jobId}/${s}`);
          if (!res.ok) {
            throw new Error(`Gagal memuat stem '${s}' (status ${res.status})`);
          }
          const arr = await res.arrayBuffer();
          const decoded = await tempCtx.decodeAudioData(arr);
          loaded[s] = decoded;
          if (decoded.duration > maxDur) maxDur = decoded.duration;
        }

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
        }
      }
    }

    loadAll();
    return () => {
      cancelled = true;
    };
  }, [apiUrl, jobId, stems]);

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

  async function handlePlay() {
    if (isPlayingRef.current || loadingStems) return;
    await startPlaybackFromOffset(currentSongPosRef.current, playbackRate);
  }

  async function handlePause() {
    if (!isPlayingRef.current || !ctxRef.current) return;
    playTokenRef.current += 1;
    const pausedAt = Math.min(duration, getCurrentSongPos());
    currentSongPosRef.current = pausedAt;
    setCurrentTime(pausedAt);
    stopAudioNodes();
    await ctxRef.current.close().catch(() => {});
    ctxRef.current = null;
    setIsPlaying(false);
  }

  async function handleStop() {
    playTokenRef.current += 1;
    stopAudioNodes();
    if (ctxRef.current) {
      await ctxRef.current.close().catch(() => {});
      ctxRef.current = null;
    }
    currentSongPosRef.current = 0;
    setCurrentTime(0);
    setIsPlaying(false);
  }

  async function handleSeekChange(nextSec: number) {
    const clamped = Math.max(0, Math.min(duration, nextSec));
    currentSongPosRef.current = clamped;
    setCurrentTime(clamped);
    if (isPlayingRef.current) {
      await startPlaybackFromOffset(clamped, playbackRate);
    }
  }

  async function handleRateChange(nextRate: number) {
    const nowPos = Math.min(duration, getCurrentSongPos());
    setPlaybackRate(nextRate);
    rateRef.current = nextRate;
    currentSongPosRef.current = nowPos;
    setCurrentTime(nowPos);

    if (isPlayingRef.current) {
      await startPlaybackFromOffset(nowPos, nextRate);
    }
  }

  // ===== Pitch / Transpose =====
  async function handlePitchChange(next: number) {
    const v = Math.max(PITCH_MIN, Math.min(PITCH_MAX, Math.round(next)));
    if (v === pitchRef.current) return;
    setPitchSemitones(v);
    pitchRef.current = v;
    if (isPlayingRef.current) {
      await startPlaybackFromOffset(
        Math.min(duration, getCurrentSongPos()),
        playbackRate,
      );
    }
  }

  // ===== Loop A-B =====
  async function applyLoop(
    enabled: boolean,
    a: number | null,
    b: number | null,
  ) {
    const valid = a !== null && b !== null && b - a >= MIN_LOOP_SEC;
    const nextEnabled = enabled && valid;
    setLoopA(a);
    setLoopB(b);
    setLoopEnabled(nextEnabled);
    loopCfgRef.current = { enabled: nextEnabled, a, b };
    if (isPlayingRef.current) {
      const pos = Math.min(duration, getCurrentSongPos());
      // Bila posisi sudah melewati B, lompat ke A agar loop langsung terasa
      const resumeAt =
        nextEnabled && a !== null && b !== null && pos >= b ? a : pos;
      await startPlaybackFromOffset(resumeAt, playbackRate);
    }
  }

  function handleSetLoopA() {
    const pos = Number(getCurrentSongPos().toFixed(2));
    setLoopMsg(null);
    const keepB = loopB !== null && loopB - pos >= MIN_LOOP_SEC ? loopB : null;
    void applyLoop(keepB !== null, pos, keepB);
  }

  function handleSetLoopB() {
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
  }

  function handleLoopBars(bars: number) {
    if (loopA === null) {
      setLoopMsg("Tentukan titik A dulu.");
      return;
    }
    const beatSec = 60 / Math.max(40, Math.min(240, bpmRef.current || 120));
    const b = Number(Math.min(duration, loopA + bars * 4 * beatSec).toFixed(2));
    if (b - loopA < MIN_LOOP_SEC) {
      setLoopMsg("Titik A terlalu dekat dengan akhir lagu.");
      return;
    }
    setLoopMsg(null);
    void applyLoop(true, loopA, b);
  }

  function handleSnapLoopToBeat() {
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
  }

  // ===== Preset mixer =====
  function applyBuiltinPreset(p: BuiltinPreset) {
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
  }

  function handleSaveUserPreset() {
    const name = presetName.trim().slice(0, 40);
    if (!name) return;
    const snapshot: UserPreset = {
      name,
      masterStemsVolume,
      tracks: JSON.parse(JSON.stringify(tracks)) as UserPreset["tracks"],
    };
    const exists = userPresets.some((p) => p.name === name);
    if (!exists && userPresets.length >= MAX_USER_PRESETS) {
      setPresetMsg(
        `Maksimal ${MAX_USER_PRESETS} preset. Hapus salah satu dulu, atau pakai nama preset yang sudah ada untuk menimpanya.`,
      );
      return;
    }
    // Nama yang sama = timpa di tempat (urutan preset tidak berubah)
    setUserPresets((prev) =>
      prev.some((p) => p.name === name)
        ? prev.map((p) => (p.name === name ? snapshot : p))
        : [...prev, snapshot],
    );
    setPresetMsg(
      exists ? `Preset "${name}" diperbarui.` : `Preset "${name}" disimpan.`,
    );
    setPresetName("");
  }

  // Timpa preset yang sudah ada dengan setelan mixer saat ini
  function handleUpdateUserPreset(name: string) {
    const snapshot: UserPreset = {
      name,
      masterStemsVolume,
      tracks: JSON.parse(JSON.stringify(tracks)) as UserPreset["tracks"],
    };
    setUserPresets((prev) => prev.map((p) => (p.name === name ? snapshot : p)));
    setPresetMsg(`Preset "${name}" diperbarui dengan setelan mixer sekarang.`);
  }

  function handleApplyUserPreset(p: UserPreset) {
    const base = createInitialTracks();
    for (const k of ALL_STEMS) {
      const t = p.tracks[k];
      if (t) base[k] = { ...t };
    }
    setTracks(base);
    setMasterStemsVolume(p.masterStemsVolume);
    masterStemsVolRef.current = p.masterStemsVolume;
  }

  function handleDeleteUserPreset(name: string) {
    setUserPresets((prev) => prev.filter((p) => p.name !== name));
  }

  // ===== Deteksi key =====
  async function handleDetectKey(force: boolean) {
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
  }

  // ===== Lirik karaoke =====
  async function handleGenerateLyrics(force: boolean) {
    setLyricsStatus("processing");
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
        err instanceof Error ? err.message : "Gagal memulai transkripsi lirik.",
      );
    }
  }

  function applyBpmValue(nextBpmVal: number) {
    if (!Number.isFinite(nextBpmVal)) return;
    const clampedBpm = Number(
      Math.max(40, Math.min(240, nextBpmVal)).toFixed(2),
    );

    // Pertahankan ketukan terdekat dari playhead (atau awal lagu) agar fase tidak
    // bergeser saat BPM diubah; selisih BPM baru baru terasa menjauh dari titik itu.
    const oldBeatSec = 60 / Math.max(40, Math.min(240, bpmRef.current || 120));
    const oldOffset = beatOffsetRef.current || 0;
    const pivotSong = Math.max(getCurrentSongPos(), gateRef.current ?? 0);
    const pivotBeatTime =
      oldOffset + Math.round((pivotSong - oldOffset) / oldBeatSec) * oldBeatSec;
    const newBeatSec = 60 / clampedBpm;
    const newOffset = Number(mod(pivotBeatTime, newBeatSec).toFixed(3));

    setBpm(clampedBpm);
    bpmRef.current = clampedBpm;
    setBeatOffsetSec(newOffset);
    beatOffsetRef.current = newOffset;
    if (isPlayingRef.current) {
      resetAndRunMetronomeFromSongTime(getCurrentSongPos());
    }
    onSyncChange?.(jobId, clampedBpm, newOffset);
  }

  function handleTapTempo() {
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
  }

  function handleAlignBeatNow() {
    const activePos = getCurrentSongPos();
    const safeBpm = Math.max(40, Math.min(240, bpmRef.current || 120));
    const beatSec = 60 / safeBpm;

    // Cari hentakan drum terdekat (jendela tidak simetris karena reaksi manusia terlambat)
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
    onSyncChange?.(jobId, safeBpm, phaseSec);
  }

  function handleBeatOffsetChange(nextOffset: number) {
    if (!Number.isFinite(nextOffset)) return;
    const rounded = Number(nextOffset.toFixed(3));
    setBeatOffsetSec(rounded);
    beatOffsetRef.current = rounded;
    if (isPlayingRef.current) {
      resetAndRunMetronomeFromSongTime(getCurrentSongPos());
    }
    onSyncChange?.(jobId, bpmRef.current, rounded);
  }

  function handleNudgeBeatMs(deltaMs: number) {
    const next = Number(
      Math.max(-2, Math.min(2, beatOffsetRef.current + deltaMs / 1000)).toFixed(
        3,
      ),
    );
    handleBeatOffsetChange(next);
  }

  function handleResetBpm() {
    setBpm(initialBpm);
    bpmRef.current = initialBpm;
    setBeatOffsetSec(initialBeatOffset);
    beatOffsetRef.current = initialBeatOffset;
    if (isPlayingRef.current) {
      resetAndRunMetronomeFromSongTime(getCurrentSongPos());
    }
    onSyncChange?.(jobId, initialBpm, initialBeatOffset);
  }

  function updateGate(enabled: boolean, custom: number | null) {
    setGateEnabled(enabled);
    setCustomStart(custom);
    gateRef.current = enabled ? (custom ?? musicStartAuto) : null;
    if (isPlayingRef.current) {
      resetAndRunMetronomeFromSongTime(getCurrentSongPos());
    }
  }

  // Terapkan hasil analisis backend ke mixer (dipakai tombol & auto-upgrade lagu lama)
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

  async function handleReanalyze() {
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
  }

  // Lagu lama di library (analisis v1: BPM dibulatkan) di-upgrade otomatis sekali saja
  useEffect(() => {
    if (autoAnalyzedRef.current === jobId) return;
    autoAnalyzedRef.current = jobId;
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
        // Abaikan: mixer tetap memakai nilai sinkron yang ada
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [apiUrl, jobId, applyAnalysis]);

  // Terapkan respons lirik dari backend ke state (dipakai fetch awal, polling, dan tombol)
  const applyLyricsResponse = useCallback((data: LyricsResponse) => {
    if (data.status === "ready") {
      setLyricLines(Array.isArray(data.lines) ? data.lines : []);
      setLyricsLangUsed(data.language ?? "auto");
      setLyricsStatus("ready");
      setLyricsMsg(null);
    } else if (data.status === "processing") {
      setLyricsStatus("processing");
    } else if (data.status === "error") {
      setLyricsStatus("error");
      setLyricsMsg(data.error ?? "Transkripsi lirik gagal.");
    } else {
      setLyricsStatus("none");
    }
  }, []);

  // Muat key & lirik yang sudah tersimpan untuk lagu ini (tanpa memproses ulang)
  useEffect(() => {
    let cancelled = false;
    fetch(`${apiUrl}/stem-library/${jobId}/key`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { key?: KeyInfo | null } | null) => {
        if (!cancelled && data?.key) setKeyInfo(data.key);
      })
      .catch(() => {
        // Abaikan: backend lama belum punya endpoint key
      });
    fetch(`${apiUrl}/stem-library/${jobId}/lyrics`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data: LyricsResponse | null) => {
        if (!cancelled && data) applyLyricsResponse(data);
      })
      .catch(() => {
        // Abaikan: backend lama belum punya endpoint lirik
      });
    return () => {
      cancelled = true;
    };
  }, [apiUrl, jobId, applyLyricsResponse]);

  // Polling status transkripsi lirik selama masih diproses
  useEffect(() => {
    if (lyricsStatus !== "processing") return;
    const timer = window.setInterval(async () => {
      try {
        const res = await fetch(`${apiUrl}/stem-library/${jobId}/lyrics`);
        if (!res.ok) return;
        applyLyricsResponse(await res.json());
      } catch {
        // Abaikan error sesaat saat polling
      }
    }, 2500);
    return () => window.clearInterval(timer);
  }, [lyricsStatus, apiUrl, jobId, applyLyricsResponse]);

  async function handleResetAll() {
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
  }

  useEffect(() => {
    return () => {
      stopAudioNodes();
      ctxRef.current?.close().catch(() => {});
    };
  }, [stopAudioNodes]);

  async function handleDownloadMix() {
    if (duration <= 0) return;
    setExporting(true);
    try {
      const sampleRate = 44100;
      const totalSamples = Math.ceil(duration * sampleRate);
      const offlineCtx = new OfflineAudioContext(2, totalSamples, sampleRate);
      const hasSolo = stems.some((s) => tracks[s]?.solo);

      // Master bus 6 stem saat export
      const offlineMasterStems = offlineCtx.createGain();
      offlineMasterStems.gain.value = masterStemsVolume;
      const offlinePitch =
        pitchSemitones !== 0
          ? await createPitchNode(offlineCtx, pitchSemitones)
          : null;
      if (offlinePitch) {
        offlineMasterStems.connect(offlinePitch.node);
        offlinePitch.node.connect(offlineCtx.destination);
      } else {
        offlineMasterStems.connect(offlineCtx.destination);
        if (pitchSemitones !== 0) {
          setPitchNotice(
            "Export dirender tanpa pitch shift (AudioWorklet tidak tersedia).",
          );
        }
      }

      for (const s of stems) {
        const buf = buffers[s];
        if (!buf) continue;
        const ctrl = tracks[s] ?? DEFAULT_TRACK;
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

      if (metroEnabled && metroVolume > 0) {
        // Samakan latensi pitch shifter agar klik tetap pas dengan lagu
        const metroBus = offlineCtx.createDelay(0.5);
        metroBus.delayTime.value = offlinePitch
          ? offlinePitch.latencySamples / sampleRate
          : 0;
        metroBus.connect(offlineCtx.destination);
        const safeBpm = Math.max(40, Math.min(240, bpm || 120));
        const secondsPerBeat = 60 / safeBpm;
        const offset = beatOffsetSec || 0;
        const gate = gateEnabled ? (customStart ?? musicStartAuto) : null;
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
          g.gain.exponentialRampToValueAtTime(metroVolume, t + 0.002);
          g.gain.exponentialRampToValueAtTime(
            0.0001,
            Math.min(duration, t + 0.04),
          );

          p.pan.value = metroPan;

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
  }

  function updateTrack(stem: StemName, patch: Partial<TrackControl>) {
    setTracks((prev) => ({
      ...prev,
      [stem]: { ...prev[stem], ...patch },
    }));
  }

  if (loadingStems) {
    return (
      <p className="text-sm text-zinc-400">
        Memuat audio tiap instrumen ke mixer...
      </p>
    );
  }

  if (loadError) {
    return (
      <p className="rounded-lg bg-red-950/60 border border-red-800 p-3 text-sm text-red-300">
        {loadError}
      </p>
    );
  }

  // Variabel tampilan lirik karaoke (dihitung dari posisi lagu saat ini)
  const lyricsNoSpace = lyricsLangUsed === "ja" || lyricsLangUsed === "zh";
  let lastStartedIdx = -1;
  for (let i = 0; i < lyricLines.length; i++) {
    if (lyricLines[i].start - 0.35 <= currentTime) lastStartedIdx = i;
    else break;
  }
  const lyricsBetween =
    lastStartedIdx >= 0 && currentTime > lyricLines[lastStartedIdx].end + 1.5;
  const curLine =
    lastStartedIdx >= 0 && !lyricsBetween ? lyricLines[lastStartedIdx] : null;
  const prevLine =
    lastStartedIdx >= 0
      ? lyricsBetween
        ? lyricLines[lastStartedIdx]
        : lyricLines[lastStartedIdx - 1]
      : undefined;
  const nextLine = lyricLines[lastStartedIdx + 1];
  const renderLyricWords = (line: LyricLine, live: boolean) =>
    line.words.map((w, i) => {
      const sung = live && currentTime >= w.start;
      const active = live && currentTime >= w.start && currentTime < w.end;
      return (
        <span
          key={i}
          className={
            active
              ? "text-amber-300"
              : sung
                ? "text-emerald-400"
                : live
                  ? "text-zinc-500"
                  : ""
          }
        >
          {w.text}
          {lyricsNoSpace ? "" : " "}
        </span>
      );
    });
  const timelineDur = duration > 0 ? duration : 1;

  return (
    <div className="space-y-5">
      {/* Transport + Kecepatan + Reset + Download */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-zinc-800 bg-zinc-950 p-4">
        <div className="flex flex-wrap items-center gap-2">
          {!isPlaying ? (
            <button
              type="button"
              onClick={handlePlay}
              className="rounded-lg bg-emerald-600 px-4 py-2 text-sm font-medium text-white hover:bg-emerald-500"
            >
              Play Mix
            </button>
          ) : (
            <button
              type="button"
              onClick={handlePause}
              className="rounded-lg bg-amber-600 px-4 py-2 text-sm font-medium text-white hover:bg-amber-500"
            >
              Pause
            </button>
          )}
          <button
            type="button"
            onClick={handleStop}
            className="rounded-lg border border-zinc-700 px-3.5 py-2 text-sm text-zinc-200 hover:bg-zinc-800"
          >
            Stop
          </button>
          <button
            type="button"
            onClick={handleResetAll}
            className="rounded-lg border border-zinc-700 px-3.5 py-2 text-sm text-zinc-300 hover:bg-zinc-800"
          >
            Reset Semua
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-1.5 text-xs text-zinc-300">
            <span>Kecepatan:</span>
            <select
              value={playbackRate}
              onChange={(e) => handleRateChange(Number(e.target.value))}
              className="rounded-lg border border-zinc-700 bg-zinc-900 px-2.5 py-1.5 font-mono text-xs text-zinc-100"
            >
              {PLAYBACK_RATES.map((r) => (
                <option key={r} value={r}>
                  {r}x
                </option>
              ))}
            </select>
          </label>

          <button
            type="button"
            onClick={handleDownloadMix}
            disabled={exporting}
            className="rounded-lg bg-zinc-100 px-4 py-2 text-sm font-semibold text-zinc-900 hover:bg-white disabled:opacity-50"
          >
            {exporting ? "Merender Mix..." : "Download Hasil Mix (.wav)"}
          </button>
        </div>
      </div>

      {/* Master Volume Khusus 6 Stem (Terpisah dari Metronome) */}
      <div className="rounded-xl border border-zinc-800 bg-zinc-950 p-4 space-y-2">
        <div className="flex items-center justify-between text-xs">
          <span className="font-semibold text-sm text-zinc-100">
            Master Volume (6 Line Instrumen &amp; Vokal)
          </span>
          <span className="font-mono text-emerald-400">
            {Math.round(masterStemsVolume * 100)}%
          </span>
        </div>
        <input
          type="range"
          min={0}
          max={1.5}
          step={0.01}
          value={masterStemsVolume}
          onChange={(e) => setMasterStemsVolume(Number(e.target.value))}
          className="w-full accent-emerald-500"
        />
      </div>

      {/* Timeline Lagu */}
      <div className="rounded-xl border border-zinc-800 bg-zinc-950 p-4 space-y-2">
        <div className="flex items-center justify-between text-xs font-mono text-zinc-300">
          <span>Posisi: {formatTime(currentTime)}</span>
          <span>Durasi: {formatTime(duration)}</span>
        </div>
        <input
          type="range"
          min={0}
          max={duration > 0 ? duration : 1}
          step={0.1}
          value={Math.min(currentTime, duration || 1)}
          onChange={(e) => handleSeekChange(Number(e.target.value))}
          className="w-full accent-emerald-500 cursor-pointer"
        />
        {loopA !== null && (
          <div
            className="relative h-1.5 w-full rounded bg-zinc-800"
            title="Rentang loop A-B"
          >
            <div
              className={`absolute top-0 h-full rounded ${
                loopEnabled ? "bg-amber-400/80" : "bg-zinc-600"
              }`}
              style={{
                left: `${(loopA / timelineDur) * 100}%`,
                width: `${Math.max(
                  0.5,
                  (((loopB ?? loopA) - loopA) / timelineDur) * 100,
                )}%`,
              }}
            />
          </div>
        )}
        <div className="flex flex-wrap gap-1.5 pt-1">
          {[0, 30, 60, 90, 120, 150, 180]
            .filter((sec) => sec < duration)
            .map((sec) => (
              <button
                key={sec}
                type="button"
                onClick={() => handleSeekChange(sec)}
                className="rounded border border-zinc-800 bg-zinc-900 px-2 py-0.5 text-[11px] font-mono text-zinc-300 hover:border-zinc-600 hover:bg-zinc-800"
              >
                {formatTime(sec)}
              </button>
            ))}
        </div>
      </div>

      {/* Loop A-B (ulang bagian tertentu untuk latihan) */}
      <div className="rounded-xl border border-zinc-800 bg-zinc-950 p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-sm font-semibold text-zinc-100">Loop A-B</span>
          <label className="inline-flex items-center gap-2 text-xs cursor-pointer">
            <input
              type="checkbox"
              checked={loopEnabled}
              disabled={loopA === null || loopB === null}
              onChange={(e) => void applyLoop(e.target.checked, loopA, loopB)}
              className="rounded accent-emerald-500"
            />
            <span>Aktifkan loop</span>
          </label>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <button
            type="button"
            onClick={handleSetLoopA}
            className="rounded-md border border-zinc-700 bg-zinc-900 px-2.5 py-1 text-zinc-200 hover:bg-zinc-800"
          >
            Set A di posisi ini
          </button>
          <button
            type="button"
            onClick={handleSetLoopB}
            className="rounded-md border border-zinc-700 bg-zinc-900 px-2.5 py-1 text-zinc-200 hover:bg-zinc-800"
          >
            Set B di posisi ini
          </button>
          <span className="rounded bg-zinc-800 px-2 py-0.5 font-mono text-emerald-400">
            A: {loopA === null ? "--" : formatTimeDec(loopA)} • B:{" "}
            {loopB === null ? "--" : formatTimeDec(loopB)}
          </span>
          <button
            type="button"
            onClick={() => void applyLoop(false, null, null)}
            disabled={loopA === null && loopB === null}
            className="rounded-md border border-zinc-700 px-2.5 py-1 text-zinc-300 hover:bg-zinc-800 disabled:opacity-40"
          >
            Hapus Loop
          </button>
        </div>
        <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
          <span className="text-zinc-400">B = A +</span>
          {[1, 2, 4, 8].map((bars) => (
            <button
              key={bars}
              type="button"
              onClick={() => handleLoopBars(bars)}
              className="rounded-md border border-zinc-800 bg-zinc-900 px-2 py-1 font-mono text-zinc-300 hover:bg-zinc-800"
            >
              {bars} birama
            </button>
          ))}
          <button
            type="button"
            onClick={handleSnapLoopToBeat}
            className="rounded-md border border-zinc-800 bg-zinc-900 px-2 py-1 text-zinc-300 hover:bg-zinc-800"
          >
            Snap A-B ke ketukan
          </button>
        </div>
        {loopMsg && <p className="text-[11px] text-amber-300">{loopMsg}</p>}
      </div>

      {/* Lirik Karaoke (dari transkripsi stem vokal) */}
      <div className="rounded-xl border border-zinc-800 bg-zinc-950 p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-sm font-semibold text-zinc-100">
            Lirik Karaoke
          </span>
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <select
              value={lyricsLangChoice}
              onChange={(e) => setLyricsLangChoice(e.target.value)}
              disabled={lyricsStatus === "processing"}
              className="rounded-lg border border-zinc-700 bg-zinc-900 px-2 py-1.5 text-zinc-100"
            >
              <option value="auto">Bahasa: otomatis</option>
              <option value="id">Indonesia</option>
              <option value="en">English</option>
              <option value="ja">日本語 (Jepang)</option>
              <option value="ko">한국어 (Korea)</option>
              <option value="zh">中文 (Mandarin)</option>
              <option value="es">Español</option>
              <option value="ar">العربية (Arab)</option>
              <option value="ms">Melayu</option>
            </select>
            <button
              type="button"
              onClick={() =>
                void handleGenerateLyrics(lyricsStatus === "ready")
              }
              disabled={lyricsStatus === "processing"}
              className="rounded-md border border-emerald-700 bg-emerald-950/40 px-2.5 py-1.5 text-emerald-300 hover:bg-emerald-900/40 disabled:opacity-50"
            >
              {lyricsStatus === "processing"
                ? "Mentranskripsi..."
                : lyricsStatus === "ready"
                  ? "Buat Ulang Lirik"
                  : "Buat Lirik (Whisper)"}
            </button>
          </div>
        </div>

        {lyricsStatus === "none" && (
          <p className="text-xs text-zinc-400">
            Lirik dibuat dari stem vokal dengan Faster-Whisper, lalu tampil
            berjalan mengikuti lagu. Cukup dibuat sekali; hasilnya tersimpan.
          </p>
        )}
        {lyricsStatus === "processing" && (
          <p className="text-xs text-zinc-400">
            Sedang mentranskripsi vokal. Ini bisa memakan beberapa menit
            (pertama kali juga mengunduh model). Mixer tetap bisa dipakai.
          </p>
        )}
        {lyricsStatus === "error" && (
          <p className="rounded-lg bg-red-950/60 border border-red-800 p-2 text-xs text-red-300">
            {lyricsMsg}
          </p>
        )}
        {lyricsStatus === "ready" &&
          (lyricLines.length === 0 ? (
            <p className="text-xs text-zinc-400">
              Tidak ada lirik yang terdeteksi (mungkin lagu instrumental).
            </p>
          ) : (
            <>
              <div className="rounded-lg bg-black/40 p-4 text-center space-y-2 min-h-[110px]">
                <p className="text-sm text-zinc-600">
                  {prevLine ? renderLyricWords(prevLine, false) : "\u00a0"}
                </p>
                <p className="text-xl font-semibold leading-snug">
                  {curLine ? (
                    renderLyricWords(curLine, true)
                  ) : (
                    <span className="text-zinc-600">♪</span>
                  )}
                </p>
                <p className="text-sm text-zinc-500">
                  {nextLine ? renderLyricWords(nextLine, false) : "\u00a0"}
                </p>
              </div>
              <details className="text-xs">
                <summary className="cursor-pointer text-zinc-400">
                  Lihat semua lirik ({lyricLines.length} baris) • klik baris
                  untuk loncat
                </summary>
                <div className="mt-2 max-h-56 overflow-y-auto space-y-1">
                  {lyricLines.map((line, i) => (
                    <button
                      key={i}
                      type="button"
                      onClick={() =>
                        void handleSeekChange(Math.max(0, line.start - 0.3))
                      }
                      className={`block w-full rounded px-2 py-1 text-left hover:bg-zinc-800 ${
                        i === lastStartedIdx && !lyricsBetween
                          ? "bg-zinc-800 text-emerald-300"
                          : "text-zinc-300"
                      }`}
                    >
                      <span className="mr-2 font-mono text-[10px] text-zinc-500">
                        {formatTime(line.start)}
                      </span>
                      {line.words
                        .map((w) => w.text)
                        .join(lyricsNoSpace ? "" : " ")}
                    </button>
                  ))}
                </div>
              </details>
            </>
          ))}
      </div>

      {/* Metronome (Volume & Panning Sendiri + Tap Tempo + Beat Sync) */}
      <div className="rounded-xl border border-zinc-800 bg-zinc-950 p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <span
              className={`h-3 w-3 rounded-full transition-transform duration-75 ${
                beatFlash === "down"
                  ? "bg-emerald-400 scale-125 shadow-[0_0_10px_#34d399]"
                  : beatFlash === "beat"
                    ? "bg-amber-300 scale-110"
                    : "bg-zinc-700"
              }`}
              title="Indikator Ketukan Metronome"
            />
            <span className="text-sm font-semibold text-zinc-100">
              Metronome
            </span>
            <span className="rounded bg-zinc-800 px-2 py-0.5 text-[11px] font-mono text-emerald-400">
              Auto Lagu: {initialBpm.toFixed(2)} BPM • Sync{" "}
              {initialBeatOffset.toFixed(3)}s
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => applyBpmValue(bpm / 2)}
              className="rounded-md border border-zinc-800 bg-zinc-900 px-2 py-1 text-[11px] font-mono text-zinc-300 hover:bg-zinc-800"
            >
              ÷2 BPM
            </button>
            <button
              type="button"
              onClick={() => applyBpmValue(bpm * 2)}
              className="rounded-md border border-zinc-800 bg-zinc-900 px-2 py-1 text-[11px] font-mono text-zinc-300 hover:bg-zinc-800"
            >
              ×2 BPM
            </button>
            <button
              type="button"
              onClick={handleTapTempo}
              className="rounded-md border border-zinc-700 bg-zinc-900 px-2.5 py-1 text-xs text-zinc-200 hover:bg-zinc-800"
            >
              Tap BPM
            </button>
            <button
              type="button"
              onClick={handleAlignBeatNow}
              className="rounded-md border border-zinc-700 bg-zinc-900 px-2.5 py-1 text-xs text-zinc-200 hover:bg-zinc-800"
            >
              Pas Beat di Posisi Ini
            </button>
            <button
              type="button"
              onClick={() => handleNudgeBeatMs(-50)}
              className="rounded-md border border-zinc-800 bg-zinc-900 px-2 py-1 text-[11px] font-mono text-zinc-300 hover:bg-zinc-800"
            >
              -50ms
            </button>
            <button
              type="button"
              onClick={() => handleNudgeBeatMs(-10)}
              className="rounded-md border border-zinc-800 bg-zinc-900 px-2 py-1 text-[11px] font-mono text-zinc-300 hover:bg-zinc-800"
            >
              -10ms
            </button>
            <button
              type="button"
              onClick={() => handleNudgeBeatMs(10)}
              className="rounded-md border border-zinc-800 bg-zinc-900 px-2 py-1 text-[11px] font-mono text-zinc-300 hover:bg-zinc-800"
            >
              +10ms
            </button>
            <button
              type="button"
              onClick={() => handleNudgeBeatMs(50)}
              className="rounded-md border border-zinc-800 bg-zinc-900 px-2 py-1 text-[11px] font-mono text-zinc-300 hover:bg-zinc-800"
            >
              +50ms
            </button>
            {(bpm !== initialBpm || beatOffsetSec !== initialBeatOffset) && (
              <button
                type="button"
                onClick={handleResetBpm}
                className="rounded-md border border-zinc-700 px-2.5 py-1 text-xs text-zinc-200 hover:bg-zinc-800"
              >
                Reset Sync ({initialBpm.toFixed(2)} /{" "}
                {initialBeatOffset.toFixed(3)}s)
              </button>
            )}
            <label className="inline-flex items-center gap-2 text-sm cursor-pointer ml-1">
              <input
                type="checkbox"
                checked={metroEnabled}
                onChange={(e) => setMetroEnabled(e.target.checked)}
                className="rounded accent-emerald-500"
              />
              <span>Aktifkan Metronome</span>
            </label>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-4 gap-4 text-xs">
          <div>
            <div className="flex items-center justify-between mb-1 gap-2">
              <span>BPM</span>
              <input
                type="number"
                min={40}
                max={240}
                step={0.01}
                value={bpm}
                onChange={(e) => applyBpmValue(Number(e.target.value))}
                className="w-20 rounded border border-zinc-700 bg-zinc-900 px-1.5 py-0.5 text-right font-mono text-xs text-zinc-100"
              />
            </div>
            <input
              type="range"
              min={40}
              max={240}
              step={0.01}
              value={bpm}
              onChange={(e) => applyBpmValue(Number(e.target.value))}
              className="w-full accent-emerald-500"
            />
          </div>

          <div>
            <div className="flex justify-between mb-1">
              <span>Geser Ketukan (Beat Grid)</span>
              <span className="font-mono">{beatOffsetSec.toFixed(3)}s</span>
            </div>
            <input
              type="range"
              min={-2}
              max={2}
              step={0.001}
              value={beatOffsetSec}
              onChange={(e) => handleBeatOffsetChange(Number(e.target.value))}
              className="w-full accent-emerald-500"
            />
          </div>

          <div>
            <div className="flex justify-between mb-1">
              <span>Volume Metronome</span>
              <span className="font-mono">
                {Math.round(metroVolume * 100)}%
              </span>
            </div>
            <input
              type="range"
              min={0}
              max={METRO_MAX_VOLUME}
              step={0.01}
              value={metroVolume}
              onChange={(e) => setMetroVolume(Number(e.target.value))}
              className="w-full accent-emerald-500"
            />
          </div>

          <div>
            <div className="flex justify-between mb-1">
              <span>Panning (Kiri / Kanan)</span>
              <span className="font-mono">
                {metroPan === 0
                  ? "Center"
                  : metroPan < 0
                    ? `L ${Math.abs(Math.round(metroPan * 100))}%`
                    : `R ${Math.round(metroPan * 100)}%`}
              </span>
            </div>
            <input
              type="range"
              min={-1}
              max={1}
              step={0.05}
              value={metroPan}
              onChange={(e) => setMetroPan(Number(e.target.value))}
              className="w-full accent-emerald-500"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 border-t border-zinc-800 pt-3 text-xs">
          <label className="inline-flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={gateEnabled}
              onChange={(e) => updateGate(e.target.checked, customStart)}
              className="rounded accent-emerald-500"
            />
            <span>Metronome mulai saat lagu masuk</span>
          </label>
          {gateEnabled && (
            <span className="rounded bg-zinc-800 px-2 py-0.5 font-mono text-emerald-400">
              Mulai di {(customStart ?? musicStartAuto).toFixed(2)}s
              {customStart === null ? " (auto)" : " (manual)"}
            </span>
          )}
          <button
            type="button"
            onClick={() =>
              updateGate(true, Number(getCurrentSongPos().toFixed(3)))
            }
            className="rounded-md border border-zinc-700 bg-zinc-900 px-2.5 py-1 text-xs text-zinc-200 hover:bg-zinc-800"
          >
            Mulai dari posisi ini
          </button>
          {customStart !== null && (
            <button
              type="button"
              onClick={() => updateGate(gateEnabled, null)}
              className="rounded-md border border-zinc-700 px-2.5 py-1 text-xs text-zinc-200 hover:bg-zinc-800"
            >
              Kembali ke auto ({musicStartAuto.toFixed(2)}s)
            </button>
          )}
          <button
            type="button"
            onClick={() => void handleReanalyze()}
            disabled={analyzing}
            className="rounded-md border border-emerald-700 bg-emerald-950/40 px-2.5 py-1 text-xs text-emerald-300 hover:bg-emerald-900/40 disabled:opacity-50"
          >
            {analyzing ? "Menganalisis..." : "Deteksi Ulang Beat (Akurat)"}
          </button>
          {analyzeMsg && (
            <span className="font-mono text-[11px] text-zinc-400">
              {analyzeMsg}
            </span>
          )}
        </div>
      </div>

      {/* Preset Mixer */}
      <div className="rounded-xl border border-zinc-800 bg-zinc-950 p-4 space-y-3">
        <span className="block text-sm font-semibold text-zinc-100">
          Preset Mixer
        </span>
        <div className="flex flex-wrap gap-1.5">
          {BUILTIN_PRESETS.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => applyBuiltinPreset(p)}
              className="rounded-md border border-zinc-700 bg-zinc-900 px-2.5 py-1 text-xs text-zinc-200 hover:bg-zinc-800"
            >
              {p.label}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-2 border-t border-zinc-800 pt-3 text-xs">
          <input
            type="text"
            value={presetName}
            maxLength={40}
            onChange={(e) => setPresetName(e.target.value)}
            placeholder="Nama preset (mis. Latihan Gitar)"
            className="min-w-[200px] flex-1 rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-zinc-100 placeholder:text-zinc-500 focus:border-emerald-500 focus:outline-none"
          />
          <button
            type="button"
            onClick={handleSaveUserPreset}
            disabled={!presetName.trim()}
            className="rounded-md border border-emerald-700 bg-emerald-950/40 px-2.5 py-1.5 text-emerald-300 hover:bg-emerald-900/40 disabled:opacity-50"
          >
            Simpan Setelan Sekarang
          </button>
        </div>
        {userPresets.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {userPresets.map((p) => (
              <span
                key={p.name}
                className="inline-flex items-center overflow-hidden rounded-md border border-emerald-800 bg-emerald-950/30 text-xs"
              >
                <button
                  type="button"
                  onClick={() => handleApplyUserPreset(p)}
                  className="px-2.5 py-1 text-emerald-200 hover:bg-emerald-900/40"
                >
                  {p.name}
                </button>
                <button
                  type="button"
                  onClick={() => handleUpdateUserPreset(p.name)}
                  title="Perbarui preset ini dengan setelan mixer sekarang"
                  aria-label={`Perbarui preset ${p.name} dengan setelan sekarang`}
                  className="border-l border-emerald-800 px-2 py-1 text-emerald-400 hover:bg-emerald-900/40"
                >
                  ↻
                </button>
                <button
                  type="button"
                  onClick={() => handleDeleteUserPreset(p.name)}
                  aria-label={`Hapus preset ${p.name}`}
                  className="border-l border-emerald-800 px-2 py-1 text-emerald-400 hover:bg-red-900/40 hover:text-red-300"
                >
                  ×
                </button>
              </span>
            ))}
          </div>
        )}
        {presetMsg && (
          <p className="text-[11px] text-emerald-400">{presetMsg}</p>
        )}
        <p className="text-[11px] text-zinc-500">
          Preset bawaan hanya mengatur Solo/Mute (volume &amp; panning tetap).
          Preset buatanmu menyimpan volume, panning, solo/mute, dan master
          volume. Klik nama preset untuk memakainya, ↻ untuk memperbaruinya
          dengan setelan sekarang, atau × untuk menghapus. Menyimpan dengan nama
          yang sama juga menimpa preset lama.
        </p>
      </div>

      {/* Transpose (Pitch Shift) + Key Lagu */}
      <div className="rounded-xl border border-zinc-800 bg-zinc-950 p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-sm font-semibold text-zinc-100">
            Transpose (Pitch Shift)
          </span>
          <span className="rounded bg-zinc-800 px-2 py-0.5 font-mono text-xs text-emerald-400">
            {pitchSemitones > 0 ? `+${pitchSemitones}` : pitchSemitones}{" "}
            semitone
          </span>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void handlePitchChange(pitchSemitones - 1)}
            disabled={pitchSemitones <= PITCH_MIN}
            className="h-8 w-8 rounded-md border border-zinc-700 text-zinc-200 hover:bg-zinc-800 disabled:opacity-40"
            aria-label="Turunkan satu semitone"
          >
            −
          </button>
          <input
            type="range"
            min={PITCH_MIN}
            max={PITCH_MAX}
            step={1}
            value={pitchSemitones}
            onChange={(e) => void handlePitchChange(Number(e.target.value))}
            className="flex-1 accent-emerald-500"
          />
          <button
            type="button"
            onClick={() => void handlePitchChange(pitchSemitones + 1)}
            disabled={pitchSemitones >= PITCH_MAX}
            className="h-8 w-8 rounded-md border border-zinc-700 text-zinc-200 hover:bg-zinc-800 disabled:opacity-40"
            aria-label="Naikkan satu semitone"
          >
            +
          </button>
          <button
            type="button"
            onClick={() => void handlePitchChange(0)}
            disabled={pitchSemitones === 0}
            className="rounded-md border border-zinc-700 px-2.5 py-1.5 text-xs text-zinc-200 hover:bg-zinc-800 disabled:opacity-40"
          >
            Reset
          </button>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs">
          {keyInfo ? (
            <>
              <span className="rounded bg-zinc-800 px-2 py-0.5 font-mono text-emerald-400">
                Key asli: {keyLabel(keyInfo, 0)}
              </span>
              {pitchSemitones !== 0 && (
                <span className="rounded bg-amber-500/15 px-2 py-0.5 font-mono text-amber-300">
                  Key sekarang: {keyLabel(keyInfo, pitchSemitones, false)}
                </span>
              )}
            </>
          ) : (
            <span className="text-zinc-400">Key lagu belum dideteksi.</span>
          )}
          <button
            type="button"
            onClick={() => void handleDetectKey(Boolean(keyInfo))}
            disabled={keyLoading}
            className="rounded-md border border-emerald-700 bg-emerald-950/40 px-2.5 py-1 text-emerald-300 hover:bg-emerald-900/40 disabled:opacity-50"
          >
            {keyLoading
              ? "Mendeteksi..."
              : keyInfo
                ? "Deteksi Ulang Key"
                : "Deteksi Key"}
          </button>
          {keyMsg && <span className="text-red-300">{keyMsg}</span>}
        </div>
        {pitchNotice && (
          <p className="text-[11px] text-amber-300">{pitchNotice}</p>
        )}
        <p className="text-[11px] text-zinc-500">
          Mengubah nada tanpa mengubah tempo; hasil terbaik di kisaran ±3
          semitone. Metronome tidak ikut berubah. Mengubah transpose saat lagu
          diputar akan memulai ulang pemutaran dari posisi saat ini. Key hasil
          deteksi berupa perkiraan, jadi periksa dengan telingamu.
        </p>
      </div>

      {/* Channel Strip 6 Instrumen / Vokal */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        {stems.map((stem) => {
          const ctrl = tracks[stem] ?? DEFAULT_TRACK;
          return (
            <div
              key={stem}
              className="rounded-xl border border-zinc-800 bg-zinc-950 p-4 space-y-3"
            >
              <div className="flex items-center justify-between">
                <span className="text-sm font-semibold">
                  {STEM_LABELS[stem]}
                </span>
                <div className="flex gap-1.5 text-xs">
                  <button
                    type="button"
                    onClick={() => updateTrack(stem, { solo: !ctrl.solo })}
                    className={`rounded px-2 py-0.5 border ${
                      ctrl.solo
                        ? "bg-amber-500/20 border-amber-400 text-amber-300"
                        : "border-zinc-700 text-zinc-400"
                    }`}
                  >
                    S
                  </button>
                  <button
                    type="button"
                    onClick={() => updateTrack(stem, { muted: !ctrl.muted })}
                    className={`rounded px-2 py-0.5 border ${
                      ctrl.muted
                        ? "bg-red-500/20 border-red-400 text-red-300"
                        : "border-zinc-700 text-zinc-400"
                    }`}
                  >
                    M
                  </button>
                </div>
              </div>

              <div className="text-xs">
                <div className="flex justify-between mb-1">
                  <span>Volume</span>
                  <span className="font-mono">
                    {Math.round(ctrl.volume * 100)}%
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={1.5}
                  step={0.01}
                  value={ctrl.volume}
                  onChange={(e) =>
                    updateTrack(stem, { volume: Number(e.target.value) })
                  }
                  className="w-full accent-emerald-500"
                />
              </div>

              <div className="text-xs">
                <div className="flex justify-between mb-1">
                  <span>Panning</span>
                  <span className="font-mono">
                    {ctrl.pan === 0
                      ? "Center"
                      : ctrl.pan < 0
                        ? `L ${Math.abs(Math.round(ctrl.pan * 100))}%`
                        : `R ${Math.round(ctrl.pan * 100)}%`}
                  </span>
                </div>
                <input
                  type="range"
                  min={-1}
                  max={1}
                  step={0.05}
                  value={ctrl.pan}
                  onChange={(e) =>
                    updateTrack(stem, { pan: Number(e.target.value) })
                  }
                  className="w-full accent-emerald-500"
                />
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

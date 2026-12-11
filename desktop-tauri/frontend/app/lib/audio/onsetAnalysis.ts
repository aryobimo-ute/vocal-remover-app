import {
  ALL_STEMS,
  DEFAULT_TRACK,
  MAX_USER_PRESETS,
  METRO_MAX_VOLUME,
  PITCH_MAX,
  PITCH_MIN,
  PLAYBACK_RATES,
  type KeyInfo,
  type MixerSettings,
  type StemName,
  type TrackControl,
  type UserPreset,
} from "../types";

export const ONSET_HOP = 256;
export const GATE_TOLERANCE_BEATS = 0.12;

export type OnsetData = { env: Float32Array; hopSec: number; peak: number };
export type LoopRuntime = { active: boolean; a: number; b: number };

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

export function mod(n: number, m: number): number {
  return ((n % m) + m) % m;
}

export function clampNum(v: unknown, lo: number, hi: number, d: number): number {
  return typeof v === "number" && Number.isFinite(v)
    ? Math.min(hi, Math.max(lo, v))
    : d;
}

export function formatTime(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return "00:00";
  const totalSec = Math.floor(sec);
  const mins = Math.floor(totalSec / 60);
  const remSec = totalSec % 60;
  return `${String(mins).padStart(2, "0")}:${String(remSec).padStart(2, "0")}`;
}

export function formatTimeDec(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return "00:00.0";
  const mins = Math.floor(sec / 60);
  const rem = sec - mins * 60;
  return `${String(mins).padStart(2, "0")}:${rem.toFixed(1).padStart(4, "0")}`;
}

export function createInitialTracks(): Record<StemName, TrackControl> {
  return {
    drums: { ...DEFAULT_TRACK },
    bass: { ...DEFAULT_TRACK },
    guitar: { ...DEFAULT_TRACK },
    piano: { ...DEFAULT_TRACK },
    other: { ...DEFAULT_TRACK },
    vocals: { ...DEFAULT_TRACK },
  };
}

export function readUserPresets(raw: unknown): UserPreset[] {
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

export function readSettings(s?: Partial<MixerSettings> | null) {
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

export function detectMusicStartSec(buffers: AudioBuffer[]): number {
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

export function computeOnsetEnvelope(buffer: AudioBuffer): OnsetData {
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

export function snapToOnset(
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

export function mapLoopPos(lin: number, loop: LoopRuntime): number {
  if (!loop.active) return lin;
  const len = loop.b - loop.a;
  if (len <= 0 || lin < loop.b - 1e-9) return lin;
  const cycles = Math.floor((lin - loop.b) / len + 1e-9);
  const pos = loop.a + (lin - loop.b - cycles * len);
  return Math.max(loop.a, Math.min(loop.b, pos));
}

export function keyLabel(info: KeyInfo, shift: number, withRelative = true): string {
  const idx = mod(info.tonic_index + shift, 12);
  const modeLabel = info.mode === "major" ? "major" : "minor";
  const relIdx = mod(info.mode === "major" ? idx + 9 : idx + 3, 12);
  const relMode = info.mode === "major" ? "minor" : "major";
  const main = `${NOTE_NAMES[idx]} ${modeLabel}`;
  return withRelative
    ? `${main} (relatif ${NOTE_NAMES[relIdx]} ${relMode})`
    : main;
}

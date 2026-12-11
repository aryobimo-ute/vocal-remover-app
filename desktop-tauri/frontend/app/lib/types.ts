export type StemName =
  | "drums"
  | "bass"
  | "guitar"
  | "piano"
  | "other"
  | "vocals";

export type TrackControl = {
  volume: number;
  pan: number;
  muted: boolean;
  solo: boolean;
};

export type UserPreset = {
  name: string;
  masterStemsVolume: number;
  tracks: Partial<Record<StemName, TrackControl>>;
};

export type BuiltinPreset = {
  id: string;
  label: string;
  muted?: StemName[];
  solo?: StemName[];
};

export type MixerSettings = {
  masterStemsVolume: number;
  tracks: Partial<Record<StemName, TrackControl>>;
  playbackRate: number;
  metroEnabled: boolean;
  metroVolume: number;
  metroPan: number;
  gateEnabled: boolean;
  customStart: number | null;
  pitchSemitones?: number;
  loopEnabled?: boolean;
  loopA?: number | null;
  loopB?: number | null;
  userPresets?: UserPreset[];
};

export type KeyInfo = {
  tonic_index: number;
  mode: "major" | "minor";
  confidence?: number;
};

export type LyricWord = { start: number; end: number; text: string };
export type LyricLine = { start: number; end: number; words: LyricWord[] };

export type LyricsResponse = {
  status: "none" | "processing" | "ready" | "error";
  progress?: number;
  message?: string;
  lines?: LyricLine[];
  language?: string;
  error?: string;
  cancelled?: boolean;
};

export type ProcessResult = {
  job_id: string;
  type: "audio" | "video";
  download_file: string;
  subtitle_file?: string;
  ass_file?: string;
};

export type JobStatusResponse = {
  status: "processing" | "completed" | "failed" | "cancelled";
  step: string;
  progress?: number;
  message: string;
  logs: string[];
  stems?: StemName[];
  detected_bpm?: number;
  beat_offset_sec?: number;
  result: ProcessResult | null;
  error: string | null;
};

export type LibraryItem = {
  job_id: string;
  title: string;
  stems: StemName[];
  detected_bpm: number;
  beat_offset_sec?: number;
  mixer_settings?: MixerSettings | null;
  created_at: string;
};

export type HardwareInfo = {
  demucs_device: string;
  whisper_device: string;
  whisper_compute_type: string;
  whisper_model: string;
  cuda_available: boolean;
  gpu_name: string | null;
  torch_version: string;
  ffmpeg_available: boolean;
  ffprobe_available: boolean;
};

export type BackendConfig = {
  url: string;
  token: string;
  workDir: string;
  isTauri: boolean;
};

export type LanInfo = {
  lan_enabled: boolean;
  port: number;
  local_ips: string[];
  primary_url: string;
  prevent_sleep: boolean;
};

export const ALL_STEMS: StemName[] = [
  "drums",
  "bass",
  "guitar",
  "piano",
  "other",
  "vocals",
];

export const STEM_LABELS: Record<StemName, string> = {
  drums: "Drum",
  bass: "Bass",
  guitar: "Gitar",
  piano: "Keyboard / Piano",
  other: "Instrumen Lain",
  vocals: "Vokal",
};

export const DEFAULT_TRACK: TrackControl = {
  volume: 1,
  pan: 0,
  muted: false,
  solo: false,
};

export const PLAYBACK_RATES = [0.5, 0.75, 1, 1.25, 1.5, 2];
export const METRO_MAX_VOLUME = 10;
export const MIN_LOOP_SEC = 0.5;
export const PITCH_MIN = -6;
export const PITCH_MAX = 6;
export const MAX_USER_PRESETS = 12;

export const BUILTIN_PRESETS: BuiltinPreset[] = [
  { id: "all", label: "Semua Stem" },
  { id: "no-drums", label: "Minus Drum", muted: ["drums"] },
  { id: "no-bass", label: "Minus Bass", muted: ["bass"] },
  { id: "no-guitar", label: "Minus Gitar", muted: ["guitar"] },
  { id: "no-piano", label: "Minus Piano", muted: ["piano"] },
  { id: "karaoke", label: "Karaoke (Tanpa Vokal)", muted: ["vocals"] },
  { id: "vocals-only", label: "Vokal Saja", solo: ["vocals"] },
  { id: "rhythm", label: "Ritme (Drum + Bass)", solo: ["drums", "bass"] },
];

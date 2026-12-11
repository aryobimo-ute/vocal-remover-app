"use client";

import { memo } from "react";
import {
  BUILTIN_PRESETS,
  type BuiltinPreset,
  type UserPreset,
} from "../../lib/types";

type PresetPanelProps = {
  userPresets: UserPreset[];
  presetName: string;
  presetMsg: string | null;
  onPresetNameChange: (name: string) => void;
  onApplyBuiltin: (p: BuiltinPreset) => void;
  onSaveUserPreset: () => void;
  onApplyUserPreset: (p: UserPreset) => void;
  onUpdateUserPreset: (name: string) => void;
  onDeleteUserPreset: (name: string) => void;
};

const PresetPanel = memo(function PresetPanel({
  userPresets,
  presetName,
  presetMsg,
  onPresetNameChange,
  onApplyBuiltin,
  onSaveUserPreset,
  onApplyUserPreset,
  onUpdateUserPreset,
  onDeleteUserPreset,
}: PresetPanelProps) {
  return (
    <div className="rounded-xl border border-zinc-800 bg-zinc-950 p-4 space-y-3">
      <span className="block text-sm font-semibold text-zinc-100">
        Preset Mixer
      </span>
      <div className="flex flex-wrap gap-1.5">
        {BUILTIN_PRESETS.map((p) => (
          <button
            key={p.id}
            type="button"
            onClick={() => onApplyBuiltin(p)}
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
          onChange={(e) => onPresetNameChange(e.target.value)}
          placeholder="Nama preset (mis. Latihan Gitar)"
          className="min-w-[200px] flex-1 rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-zinc-100 placeholder:text-zinc-500 focus:border-emerald-500 focus:outline-none"
        />
        <button
          type="button"
          onClick={onSaveUserPreset}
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
                onClick={() => onApplyUserPreset(p)}
                className="px-2.5 py-1 text-emerald-200 hover:bg-emerald-900/40"
              >
                {p.name}
              </button>
              <button
                type="button"
                onClick={() => onUpdateUserPreset(p.name)}
                title="Perbarui preset ini dengan setelan mixer sekarang"
                aria-label={`Perbarui preset ${p.name} dengan setelan sekarang`}
                className="border-l border-emerald-800 px-2 py-1 text-emerald-400 hover:bg-emerald-900/40"
              >
                ↻
              </button>
              <button
                type="button"
                onClick={() => onDeleteUserPreset(p.name)}
                aria-label={`Hapus preset ${p.name}`}
                className="border-l border-emerald-800 px-2 py-1 text-emerald-400 hover:bg-red-900/40 hover:text-red-300"
              >
                ×
              </button>
            </span>
          ))}
        </div>
      )}
      {presetMsg && <p className="text-[11px] text-emerald-400">{presetMsg}</p>}
      <p className="text-[11px] text-zinc-500">
        Preset bawaan hanya mengatur Solo/Mute (volume &amp; panning tetap).
        Preset buatanmu menyimpan volume, panning, solo/mute, dan master
        volume.
      </p>
    </div>
  );
});

export default PresetPanel;

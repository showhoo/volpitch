/**
 * VolPitch Sound Presets, Settings Sanitizer & Toolbar Badge Formatter (`src/shared/presets.ts`).
 */

import {
  clampCents,
  clampEqGain,
  clampSemitones,
  clampSpeed,
  clampVolume,
} from "../audio/dsp-math.js";
import type { AbLoopState, AudioSettings, PresetId } from "./types.js";

export const DEFAULT_AUDIO_SETTINGS: Readonly<AudioSettings> = Object.freeze({
  volume: 100,
  muted: false,
  semitones: 0,
  cents: 0,
  speed: 1.0,
  eq: Object.freeze({ bass: 0, mid: 0, treble: 0 }),
  mono: false,
  limiter: true,
  presetId: "flat",
});

export interface SoundPresetSpec {
  id: PresetId;
  settings: Omit<AudioSettings, "presetId">;
}

export const SOUND_PRESETS: Readonly<Record<PresetId, SoundPresetSpec>> = Object.freeze({
  flat: {
    id: "flat",
    settings: {
      volume: 100,
      muted: false,
      semitones: 0,
      cents: 0,
      speed: 1.0,
      eq: { bass: 0, mid: 0, treble: 0 },
      mono: false,
      limiter: true,
    },
  },
  voice: {
    id: "voice",
    settings: {
      volume: 180,
      muted: false,
      semitones: 0,
      cents: 0,
      speed: 1.0,
      eq: { bass: -4, mid: 5, treble: 2 },
      mono: false,
      limiter: true,
    },
  },
  bass: {
    id: "bass",
    settings: {
      volume: 130,
      muted: false,
      semitones: 0,
      cents: 0,
      speed: 1.0,
      eq: { bass: 7, mid: 0, treble: 1 },
      mono: false,
      limiter: true,
    },
  },
  night: {
    id: "night",
    settings: {
      volume: 120,
      muted: false,
      semitones: 0,
      cents: 0,
      speed: 1.0,
      eq: { bass: -3, mid: 2, treble: -2 },
      mono: false,
      limiter: true,
    },
  },
  practice: {
    id: "practice",
    settings: {
      volume: 100,
      muted: false,
      semitones: 0,
      cents: 0,
      speed: 0.75,
      eq: { bass: -1, mid: 3, treble: 1 },
      mono: false,
      limiter: true,
    },
  },
});

export function cloneDefaultSettings(): AudioSettings {
  return {
    ...DEFAULT_AUDIO_SETTINGS,
    eq: { ...DEFAULT_AUDIO_SETTINGS.eq },
  };
}

export function isValidPresetId(value: unknown): value is PresetId {
  return (
    value === "flat" ||
    value === "voice" ||
    value === "bass" ||
    value === "night" ||
    value === "practice"
  );
}

export function sanitizeAudioSettings(raw: unknown): AudioSettings {
  if (!raw || typeof raw !== "object") {
    return cloneDefaultSettings();
  }
  const obj = raw as Record<string, unknown>;
  const eqObj = obj.eq && typeof obj.eq === "object" ? (obj.eq as Record<string, unknown>) : {};

  const presetRaw = obj.presetId;
  const presetId: PresetId | "custom" = isValidPresetId(presetRaw) ? presetRaw : "custom";

  const sanitized: AudioSettings = {
    volume: typeof obj.volume === "number" ? clampVolume(obj.volume) : 100,
    muted: typeof obj.muted === "boolean" ? obj.muted : false,
    semitones: typeof obj.semitones === "number" ? clampSemitones(obj.semitones) : 0,
    cents: typeof obj.cents === "number" ? clampCents(obj.cents) : 0,
    speed: typeof obj.speed === "number" ? clampSpeed(obj.speed) : 1.0,
    eq: {
      bass: typeof eqObj.bass === "number" ? clampEqGain(eqObj.bass) : 0,
      mid: typeof eqObj.mid === "number" ? clampEqGain(eqObj.mid) : 0,
      treble: typeof eqObj.treble === "number" ? clampEqGain(eqObj.treble) : 0,
    },
    mono: typeof obj.mono === "boolean" ? obj.mono : false,
    limiter: typeof obj.limiter === "boolean" ? obj.limiter : true,
    presetId,
  };

  if (isDefaultAudioSettings(sanitized)) {
    sanitized.presetId = "flat";
  }
  return sanitized;
}

export function applyPreset(presetId: PresetId): AudioSettings {
  const preset = SOUND_PRESETS[presetId];
  return {
    ...preset.settings,
    eq: { ...preset.settings.eq },
    presetId: preset.id,
  };
}

export function isDefaultAudioSettings(
  settings: AudioSettings,
  abLoop?: AbLoopState | null,
): boolean {
  const abActive = Boolean(abLoop?.enabled && abLoop.aTime !== null && abLoop.bTime !== null);
  return (
    settings.volume === 100 &&
    !settings.muted &&
    settings.semitones === 0 &&
    settings.cents === 0 &&
    Math.abs(settings.speed - 1.0) < 0.001 &&
    settings.eq.bass === 0 &&
    settings.eq.mid === 0 &&
    settings.eq.treble === 0 &&
    !settings.mono &&
    settings.limiter === true &&
    !abActive
  );
}

export interface BadgeVisual {
  text: string;
  color: string;
}

/**
 * Formats a concise <= 4-char toolbar action badge with isot.si semantic color coding:
 * - Amber (#D97706): High boost (>200%) or active A-B loop
 * - Cyan (#0284C7): Pitch shift or playback speed change
 * - Indigo (#4F46E5): Volume adjustment (<=200%) or EQ/Mono
 * - Slate (#475569): Muted
 * - Empty (""): Default flat passthrough
 */
export function formatBadgeState(
  settings: AudioSettings,
  abLoop?: AbLoopState | null,
): BadgeVisual {
  if (settings.muted || settings.volume === 0) {
    return { text: "MUTE", color: "#475569" };
  }
  if (abLoop?.enabled && abLoop.aTime !== null && abLoop.bTime !== null) {
    return { text: "AB", color: "#D97706" };
  }
  if (settings.semitones !== 0) {
    const sign = settings.semitones > 0 ? "+" : "";
    const txt = `${sign}${settings.semitones}st`;
    return { text: txt.length <= 4 ? txt : `${sign}${settings.semitones}`, color: "#0284C7" };
  }
  if (settings.cents !== 0) {
    const sign = settings.cents > 0 ? "+" : "";
    return { text: `${sign}${settings.cents}c`, color: "#0284C7" };
  }
  if (settings.volume !== 100) {
    return {
      text: `${settings.volume}%`,
      color: settings.volume > 200 ? "#D97706" : "#4F46E5",
    };
  }
  if (Math.abs(settings.speed - 1.0) >= 0.01) {
    const spdStr = settings.speed.toFixed(2).replace(/\.?0+$/, "");
    return { text: `${spdStr}x`, color: "#0284C7" };
  }
  if (
    settings.eq.bass !== 0 ||
    settings.eq.mid !== 0 ||
    settings.eq.treble !== 0 ||
    settings.mono
  ) {
    return { text: settings.mono ? "MONO" : "EQ", color: "#4F46E5" };
  }
  return { text: "", color: "#4F46E5" };
}

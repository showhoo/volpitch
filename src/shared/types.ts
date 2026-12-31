/**
 * VolPitch (音扬) Shared Types (`src/shared/types.ts`).
 */

export type VolPitchLanguage = "en" | "zh-CN";
export type ThemePreference = "auto" | "light" | "dark";
export type PresetId = "flat" | "voice" | "bass" | "night" | "practice";

export interface EqSettings {
  /** LowShelf 120 Hz gain in dB (-12..+12) */
  bass: number;
  /** Peaking 1000 Hz gain in dB (-12..+12) */
  mid: number;
  /** HighShelf 6000 Hz gain in dB (-12..+12) */
  treble: number;
}

export interface AudioSettings {
  /** Volume boost percentage (0..600, 100 = unity 1.0x gain) */
  volume: number;
  /** Explicit mute toggle */
  muted: boolean;
  /** Pitch shift in semitones (-12..+12) */
  semitones: number;
  /** Pitch fine-tuning in cents (-50..+50) */
  cents: number;
  /** Playback tempo multiplier (0.25..4.00) with preservesPitch=true */
  speed: number;
  /** 3-Band Biquad EQ */
  eq: EqSettings;
  /** Downmix stereo to balanced mono (0.5 * (L + R)) */
  mono: boolean;
  /** Soft limiter DynamicsCompressorNode to prevent clipping at high boost */
  limiter: boolean;
  /** Active preset identifier or "custom" */
  presetId: PresetId | "custom";
}

export interface AbLoopState {
  aTime: number | null;
  bTime: number | null;
  enabled: boolean;
  loopCount: number;
}

export type AbLoopAction =
  | { kind: "set-a" }
  | { kind: "set-b" }
  | { kind: "toggle" }
  | { kind: "jump-a" }
  | { kind: "clear" }
  | { kind: "nudge-a"; deltaSec: number }
  | { kind: "nudge-b"; deltaSec: number };

export type CorsSafetyKind =
  | "src-object"
  | "blob-or-data"
  | "same-origin"
  | "cors-enabled"
  | "no-source"
  | "cross-origin-unverified";

export interface MeterSnapshot {
  /** Normalized RMS amplitude [0..1] */
  rms: number;
  /** Normalized peak amplitude [0..1] */
  peak: number;
  /** RMS level in dBFS (-60..0) */
  db: number;
  /** True when peak >= 0.98 */
  clipping: boolean;
  /** True when active signal above silence floor */
  active: boolean;
}

export interface MediaStatusSnapshot {
  mediaCount: number;
  attachedCount: number;
  corsDegradedCount: number;
  corsDegraded: boolean;
  playing: boolean;
  isLiveStream: boolean;
  currentTime: number;
  duration: number;
  audioContextState: string;
  pitchActive: boolean;
  abLoop: AbLoopState;
  meter: MeterSnapshot;
}

export interface TabAudioSummary {
  tabId: number;
  title: string;
  hostname: string;
  audible: boolean;
  mutedInfo: boolean;
  active: boolean;
  controlled: boolean;
  settings: AudioSettings;
  badgeText: string;
}

export interface SiteProfile {
  hostname: string;
  settings: AudioSettings;
  updatedAt: number;
}

export interface UiPreferences {
  language: VolPitchLanguage;
  theme: ThemePreference;
  eqExpanded: boolean;
  abExpanded: boolean;
}

export interface TabFullStatePayload {
  tabId: number;
  title: string;
  hostname: string | null;
  supported: boolean;
  hostPermissionMissing: boolean;
  rememberSite: boolean;
  settings: AudioSettings;
  status: MediaStatusSnapshot;
  audioTabs: TabAudioSummary[];
}

export type RuntimeMessage =
  | { type: "VOLPITCH_PING" }
  | { type: "VOLPITCH_APPLY_SETTINGS"; settings: AudioSettings }
  | { type: "VOLPITCH_GET_STATUS" }
  | { type: "VOLPITCH_RESET" }
  | { type: "VOLPITCH_AB_ACTION"; action: AbLoopAction }
  | { type: "VOLPITCH_DISPOSE" }
  | { type: "VOLPITCH_BG_GET_TAB_STATE"; tabId?: number }
  | { type: "VOLPITCH_BG_UPDATE_SETTINGS"; tabId: number; settings: AudioSettings }
  | { type: "VOLPITCH_BG_RESET_TAB"; tabId: number }
  | { type: "VOLPITCH_BG_AB_ACTION"; tabId: number; action: AbLoopAction }
  | { type: "VOLPITCH_BG_POLL_STATUS"; tabId: number }
  | { type: "VOLPITCH_BG_LIST_TABS" }
  | { type: "VOLPITCH_BG_FOCUS_TAB"; tabId: number }
  | { type: "VOLPITCH_BG_TOGGLE_TAB_MUTE"; tabId: number }
  | {
      type: "VOLPITCH_BG_SET_SITE_REMEMBER";
      tabId: number;
      hostname: string;
      remember: boolean;
      settings: AudioSettings;
    };

export interface RuntimeResponse<T = unknown> {
  ok: boolean;
  data?: T;
  error?: string;
}

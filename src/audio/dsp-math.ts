/**
 * VolPitch Pure Audio DSP Mathematics, CORS Classifier & A-B Loop State Machine (`src/audio/dsp-math.ts`).
 *
 * 100% pure TypeScript with zero browser DOM/WebAudio globals so every mathematical invariant
 * (including 4-phase Hann exact unity-gain summation) is unit-tested directly under Node.js.
 */

import type { AbLoopAction, AbLoopState, CorsSafetyKind, MeterSnapshot } from "../shared/types.js";

/** Delay-line pitch shifter window duration (80 ms: warm lows, low latency). */
export const PITCH_WINDOW_SEC = 0.08;
/** Minimum base safety delay (2 ms) so DelayNode.delayTime never touches 0 or negative. */
export const PITCH_BASE_DELAY_SEC = 0.002;
/** DelayNode maxDelayTime parameter (well above baseDelay + window). */
export const PITCH_MAX_DELAY_SEC = 0.25;
/** Samples per period in the 8-channel modulation AudioBuffer. */
export const PITCH_BUFFER_LENGTH = 4096;
/** Four equidistant Hann-windowed overlap-add phases (0, 0.25, 0.5, 0.75). */
export const PITCH_PHASE_COUNT = 4;

/** Minimum allowed gap between A and B markers in seconds. */
export const AB_MIN_GAP_SEC = 0.25;

export function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

export function clampVolume(value: number): number {
  if (!Number.isFinite(value)) return 100;
  return Math.round(clamp(value, 0, 600));
}

export function clampSemitones(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(clamp(value, -12, 12));
}

export function clampCents(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(clamp(value, -50, 50));
}

export function clampSpeed(value: number): number {
  if (!Number.isFinite(value)) return 1.0;
  const clamped = clamp(value, 0.25, 4.0);
  return Math.round(clamped * 100) / 100;
}

export function clampEqGain(value: number): number {
  if (!Number.isFinite(value)) return 0;
  const clamped = clamp(value, -12, 12);
  return Math.round(clamped * 2) / 2;
}

export function volumePercentToGain(volumePercent: number, muted: boolean): number {
  if (muted) return 0;
  return clampVolume(volumePercent) / 100;
}

/**
 * Converts semitones (-12..+12) and cents (-50..+50) into exact frequency ratio r = 2^((s + c/100)/12).
 */
export function semitonesAndCentsToRatio(semitones: number, cents: number): number {
  const s = clampSemitones(semitones);
  const c = clampCents(cents);
  if (s === 0 && c === 0) return 1.0;
  return Math.pow(2, (s + c / 100) / 12);
}

export function isPitchBypass(semitones: number, cents: number): boolean {
  return clampSemitones(semitones) === 0 && clampCents(cents) === 0;
}

/**
 * Normalized phase wrap into [0, 1).
 */
export function wrapPhase01(phase: number): number {
  const p = phase % 1;
  return p < 0 ? p + 1 : p;
}

/**
 * Single branch weight for the 4-phase Hann window:
 *   w_k(phi) = 0.5 * sin^2(pi * wrap(phi + k / 4))
 *
 * Because sin^2(theta) + sin^2(theta + pi/4) + sin^2(theta + pi/2) + sin^2(theta + 3pi/4) === 2,
 * multiplying by 0.5 yields exact unity gain (sum === 1.000) at EVERY sample with zero amplitude ripple!
 */
export function hann4PhaseWeight(phase: number, branchIndex: number): number {
  const phiK = wrapPhase01(phase + branchIndex / PITCH_PHASE_COUNT);
  const s = Math.sin(Math.PI * phiK);
  return 0.5 * s * s;
}

export function hann4PhaseSum(phase: number): number {
  let sum = 0;
  for (let k = 0; k < PITCH_PHASE_COUNT; k++) {
    sum += hann4PhaseWeight(phase, k);
  }
  return sum;
}

export interface PitchModulationParams {
  ratio: number;
  bypass: boolean;
  direction: "up" | "down" | "flat";
  /** Sawtooth sweep frequency f = |1 - r| / W in Hz */
  modFrequencyHz: number;
  /** AudioBufferSourceNode playbackRate so 1 buffer period equals 1/f seconds */
  playbackRate: number;
  /** Intrinsic DelayNode.delayTime base offset in seconds */
  baseDelaySec: number;
  /** GainNode multiplier applied to [0, 1) ascending ramp channel (-W for up, +W for down) */
  rampScaleSec: number;
  /** Instantaneous delay slope d'(t) = 1 - r */
  delaySlopePerSec: number;
}

export function computePitchModulation(
  semitones: number,
  cents: number,
  sampleRate = 48_000,
  bufferLength = PITCH_BUFFER_LENGTH,
  windowSec = PITCH_WINDOW_SEC,
  baseDelaySec = PITCH_BASE_DELAY_SEC,
): PitchModulationParams {
  const safeRate = Number.isFinite(sampleRate) && sampleRate >= 8000 ? sampleRate : 48_000;
  const safeLen = Number.isFinite(bufferLength) && bufferLength >= 64 ? Math.round(bufferLength) : PITCH_BUFFER_LENGTH;
  const safeWindow = clamp(windowSec, 0.02, 0.2);
  const safeBase = clamp(baseDelaySec, 0.001, 0.02);

  if (isPitchBypass(semitones, cents)) {
    return {
      ratio: 1.0,
      bypass: true,
      direction: "flat",
      modFrequencyHz: 0,
      playbackRate: 0,
      baseDelaySec: safeBase,
      rampScaleSec: 0,
      delaySlopePerSec: 0,
    };
  }

  const ratio = semitonesAndCentsToRatio(semitones, cents);
  const delaySlopePerSec = 1 - ratio;
  const modFrequencyHz = Math.abs(delaySlopePerSec) / safeWindow;
  const bufferDurationSec = safeLen / safeRate;
  const playbackRate = clamp(modFrequencyHz * bufferDurationSec, 0, 16);

  if (ratio > 1) {
    // Pitch UP: delay sweeps downward from (d0 + W) to d0 as ascending ramp goes 0 -> 1
    return {
      ratio,
      bypass: false,
      direction: "up",
      modFrequencyHz,
      playbackRate,
      baseDelaySec: safeBase + safeWindow,
      rampScaleSec: -safeWindow,
      delaySlopePerSec,
    };
  }

  // Pitch DOWN: delay sweeps upward from d0 to (d0 + W) as ascending ramp goes 0 -> 1
  return {
    ratio,
    bypass: false,
    direction: "down",
    modFrequencyHz,
    playbackRate,
    baseDelaySec: safeBase,
    rampScaleSec: safeWindow,
    delaySlopePerSec,
  };
}

export interface PitchModulationChannels {
  /** 4 ascending sawtooth ramps in [0, 1), offset by 0, 0.25, 0.5, 0.75 */
  ramps: Float32Array[];
  /** 4 corresponding normalized Hann windows in [0, 0.5] whose sample-wise sum === 1.0 */
  windows: Float32Array[];
}

export function generatePitchModulationChannels(
  bufferLength = PITCH_BUFFER_LENGTH,
): PitchModulationChannels {
  const safeLen = Math.max(64, Math.round(bufferLength));
  const ramps: Float32Array[] = [];
  const windows: Float32Array[] = [];

  for (let k = 0; k < PITCH_PHASE_COUNT; k++) {
    const ramp = new Float32Array(safeLen);
    const win = new Float32Array(safeLen);
    for (let i = 0; i < safeLen; i++) {
      const phiK = wrapPhase01(i / safeLen + k / PITCH_PHASE_COUNT);
      ramp[i] = phiK;
      const s = Math.sin(Math.PI * phiK);
      win[i] = 0.5 * s * s;
    }
    ramps.push(ramp);
    windows.push(win);
  }

  return { ramps, windows };
}

/**
 * Computes RMS, Peak, dBFS, and clipping flags from an AnalyserNode time-domain float buffer.
 */
export function computeMeterLevels(samples: Float32Array | number[]): MeterSnapshot {
  const len = samples.length;
  if (len === 0) {
    return { rms: 0, peak: 0, db: -60, clipping: false, active: false };
  }

  let sumSq = 0;
  let peak = 0;
  for (let i = 0; i < len; i++) {
    const raw = samples[i] ?? 0;
    const v = Number.isFinite(raw) ? Math.abs(raw) : 0;
    if (v > peak) peak = v;
    sumSq += v * v;
  }

  const rmsRaw = Math.sqrt(sumSq / len);
  const rms = clamp(rmsRaw, 0, 1);
  const peakClamped = clamp(peak, 0, 1);
  const db = rmsRaw > 0.001 ? clamp(20 * Math.log10(rmsRaw), -60, 0) : -60;

  return {
    rms: Math.round(rms * 1000) / 1000,
    peak: Math.round(peakClamped * 1000) / 1000,
    db: Math.round(db * 10) / 10,
    clipping: peak >= 0.98,
    active: rmsRaw > 0.0025 || peak > 0.005,
  };
}

export interface CorsSafetyInput {
  currentSrc?: string | null;
  src?: string | null;
  hasSrcObject?: boolean;
  crossOrigin?: string | null;
  sourceChildUrls?: string[];
  pageOrigin: string;
}

export interface CorsSafetyDecision {
  safeForWebAudio: boolean;
  kind: CorsSafetyKind;
}

/**
 * Determines whether attaching `AudioContext.createMediaElementSource(el)` is safe
 * or would cause browser CORS tainting (which silently zeroes out the user's audio!).
 */
export function classifyMediaCorsSafety(input: CorsSafetyInput): CorsSafetyDecision {
  if (input.hasSrcObject) {
    return { safeForWebAudio: true, kind: "src-object" };
  }

  const candidateUrl =
    (input.currentSrc || "").trim() ||
    (input.src || "").trim() ||
    (input.sourceChildUrls?.find((u) => u && u.trim().length > 0)?.trim() ?? "");

  if (!candidateUrl) {
    return { safeForWebAudio: false, kind: "no-source" };
  }

  if (/^(?:blob:|data:|mediastream:)/i.test(candidateUrl)) {
    return { safeForWebAudio: true, kind: "blob-or-data" };
  }

  // Explicitly configured HTML crossOrigin attribute ("anonymous", "use-credentials", or empty attribute "")
  if (input.crossOrigin !== null && input.crossOrigin !== undefined) {
    const co = input.crossOrigin.trim().toLowerCase();
    if (co === "" || co === "anonymous" || co === "use-credentials") {
      return { safeForWebAudio: true, kind: "cors-enabled" };
    }
  }

  try {
    const parsed = new URL(candidateUrl, input.pageOrigin || "http://localhost");
    if (input.pageOrigin && parsed.origin === input.pageOrigin) {
      return { safeForWebAudio: true, kind: "same-origin" };
    }
    return { safeForWebAudio: false, kind: "cross-origin-unverified" };
  } catch {
    return { safeForWebAudio: false, kind: "cross-origin-unverified" };
  }
}

// ============================================================================
// A-B Loop Practice State Machine
// ============================================================================

export function createEmptyAbLoop(): AbLoopState {
  return {
    aTime: null,
    bTime: null,
    enabled: false,
    loopCount: 0,
  };
}

function safeDuration(duration: number, currentTime: number): number {
  if (Number.isFinite(duration) && duration > 0) return duration;
  return Math.max(3600, Number.isFinite(currentTime) ? currentTime + 60 : 3600);
}

function roundTime(t: number): number {
  return Math.round(Math.max(0, t) * 100) / 100;
}

export interface AbLoopTransition {
  state: AbLoopState;
  seekTo: number | null;
}

export function reduceAbLoop(
  prev: AbLoopState,
  action: AbLoopAction | { kind: "tick"; ended?: boolean },
  currentTimeRaw: number,
  durationRaw: number,
): AbLoopTransition {
  const cur = Number.isFinite(currentTimeRaw) && currentTimeRaw >= 0 ? currentTimeRaw : 0;
  const maxDur = safeDuration(durationRaw, cur);

  switch (action.kind) {
    case "clear":
      return { state: createEmptyAbLoop(), seekTo: null };

    case "set-a": {
      const aTime = roundTime(clamp(cur, 0, Math.max(0, maxDur - AB_MIN_GAP_SEC)));
      if (prev.bTime !== null && prev.bTime <= aTime + AB_MIN_GAP_SEC) {
        return {
          state: { aTime, bTime: null, enabled: false, loopCount: 0 },
          seekTo: null,
        };
      }
      return {
        state: { ...prev, aTime, loopCount: 0 },
        seekTo: null,
      };
    }

    case "set-b": {
      const aBase = prev.aTime !== null ? prev.aTime : 0;
      const minB = Math.min(maxDur, aBase + AB_MIN_GAP_SEC);
      const bTime = roundTime(clamp(Math.max(cur, minB), minB, maxDur));
      if (bTime <= aBase + 0.05) {
        return { state: prev, seekTo: null };
      }
      return {
        state: { aTime: roundTime(aBase), bTime, enabled: true, loopCount: 0 },
        seekTo: roundTime(aBase),
      };
    }

    case "toggle": {
      if (prev.aTime === null || prev.bTime === null || prev.bTime <= prev.aTime + 0.05) {
        return { state: { ...prev, enabled: false }, seekTo: null };
      }
      const nextEnabled = !prev.enabled;
      const needsSeek = nextEnabled && (cur < prev.aTime || cur >= prev.bTime);
      return {
        state: { ...prev, enabled: nextEnabled },
        seekTo: needsSeek ? prev.aTime : null,
      };
    }

    case "jump-a": {
      if (prev.aTime === null) return { state: prev, seekTo: null };
      return { state: prev, seekTo: prev.aTime };
    }

    case "nudge-a": {
      if (prev.aTime === null) return { state: prev, seekTo: null };
      const upper = prev.bTime !== null ? Math.max(0, prev.bTime - AB_MIN_GAP_SEC) : maxDur;
      const nextA = roundTime(clamp(prev.aTime + action.deltaSec, 0, upper));
      return {
        state: { ...prev, aTime: nextA },
        seekTo: prev.enabled && cur < nextA ? nextA : null,
      };
    }

    case "nudge-b": {
      if (prev.bTime === null) return { state: prev, seekTo: null };
      const lower = prev.aTime !== null ? prev.aTime + AB_MIN_GAP_SEC : AB_MIN_GAP_SEC;
      const nextB = roundTime(clamp(prev.bTime + action.deltaSec, lower, maxDur));
      return {
        state: { ...prev, bTime: nextB },
        seekTo: prev.enabled && cur >= nextB && prev.aTime !== null ? prev.aTime : null,
      };
    }

    case "tick": {
      if (
        !prev.enabled ||
        prev.aTime === null ||
        prev.bTime === null ||
        prev.bTime <= prev.aTime + 0.05
      ) {
        return { state: prev, seekTo: null };
      }
      if (cur >= prev.bTime || action.ended) {
        return {
          state: { ...prev, loopCount: prev.loopCount + 1 },
          seekTo: prev.aTime,
        };
      }
      return { state: prev, seekTo: null };
    }
  }
}

export function formatTimeSec(sec: number | null): string {
  if (sec === null || !Number.isFinite(sec) || sec < 0) return "--:--";
  const totalTenths = Math.floor(sec * 10);
  const tenths = totalTenths % 10;
  const totalSeconds = Math.floor(totalTenths / 10);
  const seconds = totalSeconds % 60;
  const totalMinutes = Math.floor(totalSeconds / 60);
  const minutes = totalMinutes % 60;
  const hours = Math.floor(totalMinutes / 60);

  const ss = String(seconds).padStart(2, "0");
  if (hours > 0) {
    const mm = String(minutes).padStart(2, "0");
    return `${hours}:${mm}:${ss}.${tenths}`;
  }
  return `${minutes}:${ss}.${tenths}`;
}

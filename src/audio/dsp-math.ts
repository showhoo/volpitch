/**
 * VolPitch Pure Audio DSP Mathematics, CORS Classifier, Primary Media Selector & A-B Loop State Machine
 * (`src/audio/dsp-math.ts`).
 *
 * 100% pure TypeScript with zero browser DOM/WebAudio globals so every mathematical invariant
 * (4-phase Hann unity gain, sign-flip delay bounds, click-free AudioParam smoothing,
 * live-stream guards, and multi-media priority) is unit-tested directly under Node.js.
 */

import type {
  AbLoopAction,
  AbLoopState,
  AudioSettings,
  CorsSafetyKind,
  MeterSnapshot,
} from "../shared/types.js";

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
/** Default de-zippering time constant (12 ms) for click-free runtime AudioParam updates. */
export const AUDIO_PARAM_SMOOTH_TAU_SEC = 0.012;

/** Minimum allowed gap between A and B markers in seconds. */
export const AB_MIN_GAP_SEC = 0.25;

export interface AudioParamLike {
  readonly value: number;
  setValueAtTime(value: number, startTime: number): unknown;
  setTargetAtTime(target: number, startTime: number, timeConstant: number): unknown;
  cancelScheduledValues(cancelTime: number): unknown;
  cancelAndHoldAtTime?: (cancelTime: number) => unknown;
}

/**
 * Click-free AudioParam initializer (avoids direct `.value = ...` assignment).
 */
export function initAudioParam(param: AudioParamLike, value: number, now = 0): void {
  const safeVal = Number.isFinite(value) ? value : 0;
  const safeNow = Number.isFinite(now) && now >= 0 ? now : 0;
  param.setValueAtTime(safeVal, safeNow);
}

/**
 * Click-free runtime AudioParam update using cancelAndHoldAtTime (when available) + setTargetAtTime.
 * Eliminates zipper noise, pops, and abrupt discontinuities when dragging sliders or flipping toggles.
 */
export function smoothAudioParam(
  param: AudioParamLike,
  targetValue: number,
  now: number,
  tauSec = AUDIO_PARAM_SMOOTH_TAU_SEC,
): void {
  const safeTarget = Number.isFinite(targetValue) ? targetValue : 0;
  const safeNow = Number.isFinite(now) && now >= 0 ? now : 0;
  const safeTau = Number.isFinite(tauSec) && tauSec > 0 ? tauSec : AUDIO_PARAM_SMOOTH_TAU_SEC;

  if (typeof param.cancelAndHoldAtTime === "function") {
    try {
      param.cancelAndHoldAtTime(safeNow);
    } catch {
      const safeCur = Number.isFinite(param.value) ? param.value : safeTarget;
      param.cancelScheduledValues(safeNow);
      param.setValueAtTime(safeCur, safeNow);
    }
  } else {
    const safeCur = Number.isFinite(param.value) ? param.value : safeTarget;
    param.cancelScheduledValues(safeNow);
    param.setValueAtTime(safeCur, safeNow);
  }
  param.setTargetAtTime(safeTarget, safeNow, safeTau);
}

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
 * Returns `true` ONLY when at least one Web Audio DSP stage differs from bit-transparent
 * unity passthrough (`volume=100, muted=false, semitones=0, cents=0, eq=0/0/0, mono=false`).
 * Pure playback speed changes (`speed`) use native `HTMLMediaElement.playbackRate` and do NOT
 * require hijacking the media element into an `AudioContext`.
 */
export function needsWebAudioProcessing(settings: AudioSettings): boolean {
  return (
    clampVolume(settings.volume) !== 100 ||
    Boolean(settings.muted) ||
    clampSemitones(settings.semitones) !== 0 ||
    clampCents(settings.cents) !== 0 ||
    clampEqGain(settings.eq.bass) !== 0 ||
    clampEqGain(settings.eq.mid) !== 0 ||
    clampEqGain(settings.eq.treble) !== 0 ||
    Boolean(settings.mono)
  );
}

/**
 * Determines whether the soft limiter (`DynamicsCompressorNode`) should be active in the wet path.
 * When settings are flat (100% unity, no boost) or muted or limiter toggle is off, the limiter
 * bypasses cleanly (`limiterWet -> 0, limiterDry -> 1`) for 100% bit-transparent audio.
 * Automatically re-engages whenever `settings.limiter` is enabled and either volume > 100% or
 * any EQ band has positive gain boost.
 */
export function shouldEngageLimiter(settings: AudioSettings): boolean {
  if (!settings.limiter || settings.muted || !needsWebAudioProcessing(settings)) {
    return false;
  }
  const eqBoosted =
    clampEqGain(settings.eq.bass) > 0 ||
    clampEqGain(settings.eq.mid) > 0 ||
    clampEqGain(settings.eq.treble) > 0;
  return clampVolume(settings.volume) > 100 || eqBoosted;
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
  const safeLen =
    Number.isFinite(bufferLength) && bufferLength >= 64
      ? Math.round(bufferLength)
      : PITCH_BUFFER_LENGTH;
  const safeWindow = Number.isFinite(windowSec) ? clamp(windowSec, 0.02, 0.2) : PITCH_WINDOW_SEC;
  const safeBase = Number.isFinite(baseDelaySec)
    ? clamp(baseDelaySec, 0.001, 0.02)
    : PITCH_BASE_DELAY_SEC;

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
  const playbackRate = clamp(modFrequencyHz * bufferDurationSec, 0, 64);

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

/**
 * Evaluates min/max instantaneous total DelayNode time across a synchronized exponential
 * transition between any two pitch settings (e.g. +12st <-> -12st sign flip).
 */
export function evaluatePitchTransitionDelayBounds(
  fromSemitones: number,
  fromCents: number,
  toSemitones: number,
  toCents: number,
  steps = 40,
): { minDelaySec: number; maxDelaySec: number } {
  const from = computePitchModulation(fromSemitones, fromCents);
  const to = computePitchModulation(toSemitones, toCents);
  let minDelaySec = Number.POSITIVE_INFINITY;
  let maxDelaySec = Number.NEGATIVE_INFINITY;

  for (let s = 0; s <= steps; s++) {
    const alpha = s / steps;
    const base = (1 - alpha) * from.baseDelaySec + alpha * to.baseDelaySec;
    const scale = (1 - alpha) * from.rampScaleSec + alpha * to.rampScaleSec;
    // Linear in ramp in [0, 1], so extrema occur at endpoints 0 and 1
    for (const rampVal of [0, 0.5, 1]) {
      const delay = base + scale * rampVal;
      if (delay < minDelaySec) minDelaySec = delay;
      if (delay > maxDelaySec) maxDelaySec = delay;
    }
  }
  return { minDelaySec, maxDelaySec };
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
// Multi-Media Primary Element Selector (Avoids Muted Background Ad/Feed Videos!)
// ============================================================================

export interface MediaCandidateInfo {
  paused: boolean;
  ended: boolean;
  muted: boolean;
  volume: number;
  readyState: number;
  duration: number;
  areaPx?: number;
}

/**
 * Selects the index of the primary user-facing media element on pages with multiple
 * `<video>`/`<audio>` tags (e.g., YouTube Shorts, X/Twitter feed, news sites with muted autoplay banners).
 *
 * Priority:
 *  1. Actively playing, UNMUTED (`!muted && volume > 0`) media (largest duration/area wins ties)
 *  2. Actively playing media (even if muted)
 *  3. Unmuted media with loaded finite duration > 0
 *  4. Longest finite duration / first element fallback
 */
export function selectPrimaryMediaIndex(candidates: MediaCandidateInfo[]): number {
  if (candidates.length === 0) return -1;

  let bestIndex = 0;
  let bestScore = Number.NEGATIVE_INFINITY;

  for (let i = 0; i < candidates.length; i++) {
    const c = candidates[i]!;
    const isPlayingReady = !c.paused && !c.ended && c.readyState >= 2;
    const isPlayingOrSeeking = !c.paused && !c.ended && c.readyState >= 1;
    const isAudible = !c.muted && c.volume > 0;
    const hasFiniteDur = Number.isFinite(c.duration) && c.duration > 0;
    const isLive = c.duration === Number.POSITIVE_INFINITY;

    let score = 0;
    if (isPlayingReady && isAudible) score += 1_000_000;
    else if (isPlayingOrSeeking && isAudible) score += 500_000;
    else if (isPlayingReady) score += 100_000;
    else if (isPlayingOrSeeking) score += 50_000;
    else if (isAudible && (hasFiniteDur || isLive)) score += 10_000;
    else if (hasFiniteDur || isLive) score += 1_000;

    if (hasFiniteDur) {
      score += Math.min(c.duration, 36_000) * 0.1;
    } else if (isLive) {
      score += 500;
    }

    if (typeof c.areaPx === "number" && Number.isFinite(c.areaPx) && c.areaPx > 0) {
      score += Math.min(c.areaPx, 2_000_000) * 0.0001;
    }

    if (score > bestScore) {
      bestScore = score;
      bestIndex = i;
    }
  }

  return bestIndex;
}

// ============================================================================
// Live Stream Detection & A-B Loop Practice State Machine
// ============================================================================

export function isLiveMediaDuration(duration: number): boolean {
  return duration === Number.POSITIVE_INFINITY;
}

export function createEmptyAbLoop(): AbLoopState {
  return {
    aTime: null,
    bTime: null,
    enabled: false,
    loopCount: 0,
  };
}

/**
 * Sanitizes an untrusted or persisted AbLoopState (e.g. from storage.session) so corrupted
 * non-finite values, wrong types, or inverted ranges never break playback or badge state.
 */
export function sanitizeAbLoopState(raw: unknown): AbLoopState {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return createEmptyAbLoop();
  }
  const obj = raw as Record<string, unknown>;
  const aTime =
    typeof obj.aTime === "number" && Number.isFinite(obj.aTime) && obj.aTime >= 0
      ? roundTime(obj.aTime)
      : null;
  const bTime =
    typeof obj.bTime === "number" && Number.isFinite(obj.bTime) && obj.bTime >= 0
      ? roundTime(obj.bTime)
      : null;
  const loopCount =
    typeof obj.loopCount === "number" && Number.isFinite(obj.loopCount) && obj.loopCount >= 0
      ? Math.floor(obj.loopCount)
      : 0;

  if (aTime !== null && bTime !== null && bTime <= aTime) {
    return createEmptyAbLoop();
  }
  const enabled = Boolean(obj.enabled) && aTime !== null && bTime !== null;
  return { aTime, bTime, enabled, loopCount };
}

/**
 * Tolerance (seconds) when finite media duration refines slightly below bTime (e.g. VBR audio);
 * larger drops indicate a new/shorter track and clear the stale A-B loop cleanly.
 */
export const AB_DURATION_SHRINK_TOLERANCE_SEC = 0.5;

/**
 * Reconciles an active or partially-set A-B loop against a media element's current duration.
 * Automatically clears stale markers if the media turns into a live stream (Infinity), becomes
 * shorter than `aTime + AB_MIN_GAP_SEC`, or shrinks significantly below `bTime`.
 */
export function reconcileAbLoopForDuration(
  loop: AbLoopState,
  duration: number,
): { state: AbLoopState; changed: boolean } {
  const isEmpty =
    loop.aTime === null && loop.bTime === null && !loop.enabled && loop.loopCount === 0;
  if (isEmpty) {
    return { state: loop, changed: false };
  }

  if (isLiveMediaDuration(duration)) {
    return { state: createEmptyAbLoop(), changed: true };
  }

  // Metadata not loaded yet (0 / NaN) — leave unchanged until finite duration or src-change arrives
  if (!Number.isFinite(duration) || duration <= 0) {
    return { state: loop, changed: false };
  }

  if (duration < AB_MIN_GAP_SEC - 1e-6) {
    return { state: createEmptyAbLoop(), changed: true };
  }

  if (
    loop.aTime !== null &&
    (!Number.isFinite(loop.aTime) ||
      loop.aTime < 0 ||
      duration < loop.aTime + AB_MIN_GAP_SEC - 1e-6)
  ) {
    return { state: createEmptyAbLoop(), changed: true };
  }

  if (loop.bTime !== null) {
    if (
      !Number.isFinite(loop.bTime) ||
      loop.bTime < 0 ||
      loop.bTime > duration + AB_DURATION_SHRINK_TOLERANCE_SEC
    ) {
      return { state: createEmptyAbLoop(), changed: true };
    }
    if (loop.aTime !== null && loop.bTime <= loop.aTime) {
      return { state: createEmptyAbLoop(), changed: true };
    }
    if (loop.bTime > duration) {
      const clampedB = roundTime(duration);
      if (loop.aTime !== null && clampedB < loop.aTime + AB_MIN_GAP_SEC - 1e-6) {
        return { state: createEmptyAbLoop(), changed: true };
      }
      if (clampedB !== loop.bTime) {
        return { state: { ...loop, bTime: clampedB }, changed: true };
      }
    }
  }

  return { state: loop, changed: false };
}

function safeFiniteDuration(duration: number, currentTime: number): number | null {
  if (duration === Number.POSITIVE_INFINITY) return null;
  if (Number.isFinite(duration) && duration > 0) return duration;
  if (Number.isFinite(currentTime) && currentTime >= 0) {
    return Math.max(3600, currentTime + 60);
  }
  return null;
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
  if (action.kind === "clear") {
    return { state: createEmptyAbLoop(), seekTo: null };
  }

  // Guard against Live Streams (Twitch, YouTube Live: duration === Infinity)
  if (isLiveMediaDuration(durationRaw)) {
    return { state: createEmptyAbLoop(), seekTo: null };
  }

  // Guard against ultra-short finite clips (< AB_MIN_GAP_SEC) that cannot fit a valid A-B loop
  if (Number.isFinite(durationRaw) && durationRaw > 0 && durationRaw < AB_MIN_GAP_SEC - 1e-6) {
    return { state: createEmptyAbLoop(), seekTo: null };
  }

  const cur = Number.isFinite(currentTimeRaw) && currentTimeRaw >= 0 ? currentTimeRaw : 0;
  const maxDur = safeFiniteDuration(durationRaw, cur);
  if (maxDur === null) {
    return { state: createEmptyAbLoop(), seekTo: null };
  }

  switch (action.kind) {
    case "set-a": {
      const aTime = roundTime(clamp(cur, 0, Math.max(0, maxDur - AB_MIN_GAP_SEC)));
      if (prev.bTime !== null && prev.bTime < aTime + AB_MIN_GAP_SEC - 1e-6) {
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
      const clampedCur = roundTime(clamp(cur, 0, maxDur));

      // Auto-swap cleanly when user clicks Set B earlier than existing A (e.g. A=30s, Set B at 10s -> A=10s, B=30s)
      if (prev.aTime !== null && clampedCur < prev.aTime) {
        let newA = clampedCur;
        let newB = roundTime(clamp(prev.aTime, 0, maxDur));
        if (newB - newA < AB_MIN_GAP_SEC) {
          newA = roundTime(Math.max(0, newB - AB_MIN_GAP_SEC));
          if (newB - newA < AB_MIN_GAP_SEC) {
            newB = roundTime(Math.min(maxDur, newA + AB_MIN_GAP_SEC));
          }
        }
        if (newB - newA < AB_MIN_GAP_SEC - 1e-6) {
          return { state: prev, seekTo: null };
        }
        return {
          state: { aTime: newA, bTime: newB, enabled: true, loopCount: 0 },
          seekTo: newA,
        };
      }

      const aBase = prev.aTime !== null ? roundTime(clamp(prev.aTime, 0, maxDur)) : 0;
      const minB = Math.min(maxDur, aBase + AB_MIN_GAP_SEC);
      const bTime = roundTime(clamp(Math.max(clampedCur, minB), minB, maxDur));
      if (bTime - aBase < AB_MIN_GAP_SEC - 1e-6) {
        return { state: prev, seekTo: null };
      }
      return {
        state: { aTime: aBase, bTime, enabled: true, loopCount: 0 },
        seekTo: aBase,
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
      const delta = Number.isFinite(action.deltaSec) ? clamp(action.deltaSec, -10, 10) : 0;
      const maxAllowableA = Math.max(0, maxDur - AB_MIN_GAP_SEC);
      const upper =
        prev.bTime !== null
          ? Math.max(0, Math.min(maxAllowableA, prev.bTime - AB_MIN_GAP_SEC))
          : maxAllowableA;
      const nextA = roundTime(clamp(prev.aTime + delta, 0, upper));
      if (prev.bTime !== null && nextA >= prev.bTime) {
        return { state: prev, seekTo: null };
      }
      return {
        state: { ...prev, aTime: nextA },
        seekTo: prev.enabled && cur < nextA ? nextA : null,
      };
    }

    case "nudge-b": {
      if (prev.bTime === null) return { state: prev, seekTo: null };
      const delta = Number.isFinite(action.deltaSec) ? clamp(action.deltaSec, -10, 10) : 0;
      const lower = Math.min(
        maxDur,
        prev.aTime !== null ? prev.aTime + AB_MIN_GAP_SEC : AB_MIN_GAP_SEC,
      );
      const nextB = roundTime(clamp(prev.bTime + delta, lower, maxDur));
      if (prev.aTime !== null && nextB <= prev.aTime) {
        return { state: prev, seekTo: null };
      }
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
      const reconciled = reconcileAbLoopForDuration(prev, durationRaw);
      const active = reconciled.state;
      if (!active.enabled || active.aTime === null || active.bTime === null) {
        return { state: active, seekTo: null };
      }
      if (cur >= active.bTime || action.ended) {
        return {
          state: { ...active, loopCount: active.loopCount + 1 },
          seekTo: active.aTime,
        };
      }
      return { state: active, seekTo: null };
    }
  }
}

export function sanitizeAbLoopAction(raw: unknown): AbLoopAction | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  switch (obj.kind) {
    case "set-a":
    case "set-b":
    case "toggle":
    case "jump-a":
    case "clear":
      return { kind: obj.kind };
    case "nudge-a":
    case "nudge-b": {
      const delta =
        typeof obj.deltaSec === "number" && Number.isFinite(obj.deltaSec)
          ? clamp(obj.deltaSec, -10, 10)
          : 0;
      return { kind: obj.kind, deltaSec: delta };
    }
    default:
      return null;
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

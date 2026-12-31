/**
 * CSP-Proof 4-Phase Hann-Windowed Native Web Audio Delay-Line Pitch Shifter
 * (`src/audio/pitch-shifter.ts`).
 *
 * Uses ONLY standard native Web Audio nodes (1x 8-channel AudioBufferSourceNode,
 * 1x ChannelSplitterNode(8), 4x DelayNode, 4x ramp-scale GainNode, 4x Hann-window GainNode).
 * Zero AudioWorklet, zero blob: Workers, 100% immune to strict page CSPs (YouTube/Spotify/Bilibili).
 *
 * Zero direct AudioParam.value mutations:
 *  - Initialization uses `initAudioParam(param, val, now)` (`setValueAtTime`).
 *  - All runtime updates use `smoothAudioParam(param, val, now, 0.012)` (`cancelAndHoldAtTime` + `setTargetAtTime`),
 *    eliminating clicks, pops, zipper noise, and out-of-range transients across +st <-> -st sign flips.
 */

import {
  AUDIO_PARAM_SMOOTH_TAU_SEC,
  PITCH_BASE_DELAY_SEC,
  PITCH_BUFFER_LENGTH,
  PITCH_MAX_DELAY_SEC,
  PITCH_PHASE_COUNT,
  PITCH_WINDOW_SEC,
  clampCents,
  clampSemitones,
  computePitchModulation,
  generatePitchModulationChannels,
  initAudioParam,
  smoothAudioParam,
} from "./dsp-math.js";

export class FourPhasePitchShifter {
  readonly input: GainNode;
  readonly output: GainNode;

  private readonly ctx: AudioContext;
  private readonly bypassGain: GainNode;
  private readonly wetInputGain: GainNode;
  private readonly wetOutputGain: GainNode;

  private modulator: AudioBufferSourceNode | null = null;
  private splitter: ChannelSplitterNode | null = null;
  private delays: DelayNode[] = [];
  private rampScales: GainNode[] = [];
  private windowGains: GainNode[] = [];

  private active = false;
  private disposed = false;
  private semitones = 0;
  private cents = 0;

  constructor(ctx: AudioContext) {
    this.ctx = ctx;
    const now = ctx.currentTime;

    this.input = ctx.createGain();
    this.output = ctx.createGain();
    initAudioParam(this.input.gain, 1, now);
    initAudioParam(this.output.gain, 1, now);

    // 0ms bit-transparent dry bypass path (active by default when 0st / 0c)
    this.bypassGain = ctx.createGain();
    initAudioParam(this.bypassGain.gain, 1, now);

    // Wet pitch-shifted path (muted & lazy-initialized until pitch != 0)
    this.wetInputGain = ctx.createGain();
    initAudioParam(this.wetInputGain.gain, 0, now);

    this.wetOutputGain = ctx.createGain();
    initAudioParam(this.wetOutputGain.gain, 0, now);

    this.input.connect(this.bypassGain);
    this.bypassGain.connect(this.output);
    this.input.connect(this.wetInputGain);
    this.wetOutputGain.connect(this.output);
  }

  get isActive(): boolean {
    return this.active;
  }

  get currentSemitones(): number {
    return this.semitones;
  }

  get currentCents(): number {
    return this.cents;
  }

  private ensureWetGraphInitialized(): void {
    if (this.modulator || this.disposed) return;

    const now = this.ctx.currentTime;
    const safeSampleRate =
      Number.isFinite(this.ctx.sampleRate) && this.ctx.sampleRate >= 8000
        ? this.ctx.sampleRate
        : 48_000;
    const { ramps, windows } = generatePitchModulationChannels(PITCH_BUFFER_LENGTH);
    const modBuffer = this.ctx.createBuffer(
      PITCH_PHASE_COUNT * 2,
      PITCH_BUFFER_LENGTH,
      safeSampleRate,
    );

    for (let k = 0; k < PITCH_PHASE_COUNT; k++) {
      const rampData = ramps[k];
      const winData = windows[k];
      if (rampData) modBuffer.copyToChannel(new Float32Array(rampData), k);
      if (winData) modBuffer.copyToChannel(new Float32Array(winData), PITCH_PHASE_COUNT + k);
    }

    const modulator = this.ctx.createBufferSource();
    modulator.buffer = modBuffer;
    modulator.loop = true;
    initAudioParam(modulator.playbackRate, 0, now);

    // Explicit 8-channel discrete splitter prevents Web Audio stereo downmixing
    const splitter = this.ctx.createChannelSplitter(PITCH_PHASE_COUNT * 2);
    splitter.channelCount = PITCH_PHASE_COUNT * 2;
    splitter.channelCountMode = "explicit";
    splitter.channelInterpretation = "discrete";
    modulator.connect(splitter);

    const delays: DelayNode[] = [];
    const rampScales: GainNode[] = [];
    const windowGains: GainNode[] = [];

    for (let k = 0; k < PITCH_PHASE_COUNT; k++) {
      const delay = this.ctx.createDelay(PITCH_MAX_DELAY_SEC);
      initAudioParam(delay.delayTime, PITCH_BASE_DELAY_SEC, now);

      const rampScale = this.ctx.createGain();
      initAudioParam(rampScale.gain, 0, now);

      // CRITICAL: intrinsic gain MUST be 0 so the Hann window channel (0..0.5) drives gain directly
      const winGain = this.ctx.createGain();
      initAudioParam(winGain.gain, 0, now);

      // Audio path for branch k (preserves full stereo L/R)
      this.wetInputGain.connect(delay);
      delay.connect(winGain);
      winGain.connect(this.wetOutputGain);

      // Phase-locked modulation path for branch k
      splitter.connect(rampScale, k, 0);
      rampScale.connect(delay.delayTime);
      splitter.connect(winGain.gain, PITCH_PHASE_COUNT + k);

      delays.push(delay);
      rampScales.push(rampScale);
      windowGains.push(winGain);
    }

    modulator.start(now);

    this.modulator = modulator;
    this.splitter = splitter;
    this.delays = delays;
    this.rampScales = rampScales;
    this.windowGains = windowGains;
  }

  /**
   * Updates pitch shift in semitones (-12..+12) and cents (-50..+50).
   * Automatically engages bit-transparent bypass when both equal 0.
   * Synchronized de-zippering guarantees delayTime stays strictly within [d0, d0 + W]
   * even across rapid positive <-> negative pitch sign flips.
   */
  setPitch(semitones: number, cents: number): void {
    if (this.disposed) return;

    const clampedSemitones = clampSemitones(semitones);
    const clampedCents = clampCents(cents);
    const params = computePitchModulation(
      clampedSemitones,
      clampedCents,
      this.ctx.sampleRate,
      PITCH_BUFFER_LENGTH,
      PITCH_WINDOW_SEC,
      PITCH_BASE_DELAY_SEC,
    );
    const now = this.ctx.currentTime;

    this.semitones = params.bypass ? 0 : clampedSemitones;
    this.cents = params.bypass ? 0 : clampedCents;

    if (params.bypass) {
      this.active = false;
      smoothAudioParam(this.bypassGain.gain, 1, now, AUDIO_PARAM_SMOOTH_TAU_SEC);
      smoothAudioParam(this.wetInputGain.gain, 0, now, AUDIO_PARAM_SMOOTH_TAU_SEC);
      smoothAudioParam(this.wetOutputGain.gain, 0, now, AUDIO_PARAM_SMOOTH_TAU_SEC);
      if (this.modulator) {
        smoothAudioParam(this.modulator.playbackRate, 0, now, AUDIO_PARAM_SMOOTH_TAU_SEC);
      }
      return;
    }

    this.ensureWetGraphInitialized();
    this.active = true;

    if (this.modulator) {
      smoothAudioParam(
        this.modulator.playbackRate,
        params.playbackRate,
        now,
        AUDIO_PARAM_SMOOTH_TAU_SEC,
      );
    }
    for (let k = 0; k < this.delays.length; k++) {
      const delay = this.delays[k];
      const rampScale = this.rampScales[k];
      if (delay) {
        smoothAudioParam(delay.delayTime, params.baseDelaySec, now, AUDIO_PARAM_SMOOTH_TAU_SEC);
      }
      if (rampScale) {
        smoothAudioParam(rampScale.gain, params.rampScaleSec, now, AUDIO_PARAM_SMOOTH_TAU_SEC);
      }
    }

    smoothAudioParam(this.bypassGain.gain, 0, now, AUDIO_PARAM_SMOOTH_TAU_SEC);
    smoothAudioParam(this.wetInputGain.gain, 1, now, AUDIO_PARAM_SMOOTH_TAU_SEC);
    smoothAudioParam(this.wetOutputGain.gain, 1, now, AUDIO_PARAM_SMOOTH_TAU_SEC);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.active = false;

    try {
      this.modulator?.stop();
    } catch {
      // ignore if already stopped
    }
    try {
      this.modulator?.disconnect();
      this.splitter?.disconnect();
      for (const n of this.delays) n.disconnect();
      for (const n of this.rampScales) n.disconnect();
      for (const n of this.windowGains) n.disconnect();
      this.bypassGain.disconnect();
      this.wetInputGain.disconnect();
      this.wetOutputGain.disconnect();
      this.input.disconnect();
      this.output.disconnect();
    } catch {
      // ignore disconnect errors during teardown
    }

    this.modulator = null;
    this.splitter = null;
    this.delays = [];
    this.rampScales = [];
    this.windowGains = [];
  }
}

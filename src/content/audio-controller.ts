/**
 * VolPitch On-Demand Content Audio Controller (`src/content/audio-controller.ts`).
 *
 * Bundled as a self-contained IIFE and dynamically injected ONLY when the user opens VolPitch,
 * triggers a shortcut, or visits a remembered hostname (zero idle overhead on normal tabs).
 *
 * Capabilities:
 * - Discovers all <video>/<audio> across light DOM, open Shadow DOM, and MutationObserver additions.
 * - Tracks attached media elements in a WeakMap (never double-calls createMediaElementSource).
 * - CORS Safety Guard: never silences unverified cross-origin direct media URLs; degrades cleanly
 *   to native volume/speed + A-B loop and reports honest status back to popup.
 * - Master Web Audio DSP Chain:
 *   MediaElementSource -> 4-Phase Hann PitchShifter (or 0ms bypass) -> 3-Band Biquad EQ ->
 *   Mono Downmix Toggle -> 0–600% Volume Gain -> Soft Limiter DynamicsCompressor -> Analyser -> Destination.
 * - Playback speed (0.25x–4.00x) with preservesPitch=true and player reset resistance.
 * - A-B Loop Practice Engine with 50ms precision wrap-around.
 */

import {
  classifyMediaCorsSafety,
  computeMeterLevels,
  createEmptyAbLoop,
  reduceAbLoop,
  volumePercentToGain,
} from "../audio/dsp-math.js";
import { FourPhasePitchShifter } from "../audio/pitch-shifter.js";
import { cloneDefaultSettings, sanitizeAudioSettings } from "../shared/presets.js";
import type {
  AbLoopAction,
  AbLoopState,
  AudioSettings,
  MediaStatusSnapshot,
  RuntimeMessage,
  RuntimeResponse,
} from "../shared/types.js";

/* eslint-disable @typescript-eslint/no-explicit-any */

interface AttachedMediaRecord {
  source: MediaElementAudioSourceNode;
  ctx: AudioContext;
}

interface MediaElementCompat extends HTMLMediaElement {
  mozPreservesPitch?: boolean;
  webkitPreservesPitch?: boolean;
}

const PARAM_TAU_SEC = 0.015;
const CONTROLLER_GLOBAL_KEY = "__volpitchAudioControllerV1";

class VolPitchTabController {
  private ctx: AudioContext | null = null;
  private masterInput: GainNode | null = null;
  private pitchShifter: FourPhasePitchShifter | null = null;
  private eqBass: BiquadFilterNode | null = null;
  private eqMid: BiquadFilterNode | null = null;
  private eqTreble: BiquadFilterNode | null = null;
  private stereoGate: GainNode | null = null;
  private monoSum: GainNode | null = null;
  private monoGate: GainNode | null = null;
  private volumeGain: GainNode | null = null;
  private limiter: DynamicsCompressorNode | null = null;
  private limiterWet: GainNode | null = null;
  private limiterDry: GainNode | null = null;
  private analyser: AnalyserNode | null = null;
  private analyserBuf: Float32Array<ArrayBuffer> | null = null;

  private readonly attachedMap = new WeakMap<HTMLMediaElement, AttachedMediaRecord>();
  private readonly observedSet = new WeakSet<HTMLMediaElement>();
  private readonly corsDegradedSet = new WeakSet<HTMLMediaElement>();
  private readonly rateRetryCounts = new WeakMap<HTMLMediaElement, { count: number; windowStart: number }>();
  private readonly trackedElements = new Set<HTMLMediaElement>();

  private settings: AudioSettings = cloneDefaultSettings();
  private abLoop: AbLoopState = createEmptyAbLoop();
  private abTimer: number | null = null;
  private observer: MutationObserver | null = null;
  private applyingRateGuard = false;
  private disposed = false;

  constructor() {
    this.scanAndBindAllMedia();
    this.startMutationObserver();
    this.installMessageListener();
  }

  private ensureAudioGraph(): AudioContext | null {
    if (this.ctx) return this.ctx;
    const AudioCtxCtor =
      globalThis.AudioContext ??
      (globalThis as Record<string, any>).webkitAudioContext;
    if (typeof AudioCtxCtor !== "function") return null;

    const ctx: AudioContext = new AudioCtxCtor();
    const masterInput = ctx.createGain();
    masterInput.gain.value = 1;

    const pitchShifter = new FourPhasePitchShifter(ctx);

    const eqBass = ctx.createBiquadFilter();
    eqBass.type = "lowshelf";
    eqBass.frequency.value = 120;
    eqBass.gain.value = 0;

    const eqMid = ctx.createBiquadFilter();
    eqMid.type = "peaking";
    eqMid.frequency.value = 1000;
    eqMid.Q.value = 1.0;
    eqMid.gain.value = 0;

    const eqTreble = ctx.createBiquadFilter();
    eqTreble.type = "highshelf";
    eqTreble.frequency.value = 6000;
    eqTreble.gain.value = 0;

    // Click-free Stereo vs Mono (0.5 * (L + R)) parallel crossfade
    const stereoGate = ctx.createGain();
    stereoGate.gain.value = 1;

    const monoSum = ctx.createGain();
    monoSum.channelCount = 1;
    monoSum.channelCountMode = "explicit";
    monoSum.channelInterpretation = "speakers";

    const monoGate = ctx.createGain();
    monoGate.gain.value = 0;

    const volumeGain = ctx.createGain();
    volumeGain.gain.value = 1;

    // Soft Limiter preventing harsh digital clipping at up to 600% volume boost
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -1;
    limiter.knee.value = 6;
    limiter.ratio.value = 12;
    limiter.attack.value = 0.003;
    limiter.release.value = 0.05;

    const limiterWet = ctx.createGain();
    limiterWet.gain.value = 1;

    const limiterDry = ctx.createGain();
    limiterDry.gain.value = 0;

    const analyser = ctx.createAnalyser();
    analyser.fftSize = 256;
    analyser.smoothingTimeConstant = 0.72;

    // Connect chain
    masterInput.connect(pitchShifter.input);
    pitchShifter.output.connect(eqBass);
    eqBass.connect(eqMid);
    eqMid.connect(eqTreble);

    eqTreble.connect(stereoGate);
    stereoGate.connect(volumeGain);

    eqTreble.connect(monoSum);
    monoSum.connect(monoGate);
    monoGate.connect(volumeGain);

    volumeGain.connect(limiter);
    limiter.connect(limiterWet);
    limiterWet.connect(analyser);

    volumeGain.connect(limiterDry);
    limiterDry.connect(analyser);

    analyser.connect(ctx.destination);

    this.ctx = ctx;
    this.masterInput = masterInput;
    this.pitchShifter = pitchShifter;
    this.eqBass = eqBass;
    this.eqMid = eqMid;
    this.eqTreble = eqTreble;
    this.stereoGate = stereoGate;
    this.monoSum = monoSum;
    this.monoGate = monoGate;
    this.volumeGain = volumeGain;
    this.limiter = limiter;
    this.limiterWet = limiterWet;
    this.limiterDry = limiterDry;
    this.analyser = analyser;
    this.analyserBuf = new Float32Array(new ArrayBuffer(analyser.fftSize * 4));

    return ctx;
  }

  private resumeContextIfNeeded(): void {
    if (this.ctx && this.ctx.state === "suspended") {
      this.ctx.resume().catch(() => {
        // Browser may require a user gesture; retried automatically on next play/control event
      });
    }
  }

  private collectMediaElements(root: Document | ShadowRoot | Element, out: Set<HTMLMediaElement>): void {
    if (root instanceof HTMLMediaElement) {
      out.add(root);
    }
    if ("querySelectorAll" in root) {
      const media = root.querySelectorAll("video, audio");
      for (const node of media) {
        if (node instanceof HTMLMediaElement) {
          out.add(node);
        }
      }
      // Penetrate open Shadow DOM trees
      const all = root.querySelectorAll("*");
      for (const el of all) {
        if (el.shadowRoot) {
          this.collectMediaElements(el.shadowRoot, out);
        }
      }
    }
  }

  private scanAndBindAllMedia(): void {
    if (this.disposed) return;

    // Prune disconnected elements from tracked set
    for (const el of Array.from(this.trackedElements)) {
      if (!el.isConnected) {
        this.trackedElements.delete(el);
      }
    }

    const found = new Set<HTMLMediaElement>();
    if (typeof document !== "undefined") {
      this.collectMediaElements(document, found);
    }

    for (const el of found) {
      this.trackedElements.add(el);
      this.bindElementLifecycle(el);
      this.tryAttachElement(el);
      this.applyPlaybackSpeedToElement(el);
    }
  }

  private bindElementLifecycle(el: HTMLMediaElement): void {
    if (this.observedSet.has(el)) return;
    this.observedSet.add(el);

    const onMediaReady = () => {
      if (this.disposed) return;
      this.tryAttachElement(el);
      this.applyPlaybackSpeedToElement(el);
      this.resumeContextIfNeeded();
    };

    el.addEventListener("loadedmetadata", onMediaReady);
    el.addEventListener("play", onMediaReady);
    el.addEventListener("playing", onMediaReady);

    el.addEventListener("ratechange", () => {
      if (this.disposed || this.applyingRateGuard) return;
      if (Math.abs(this.settings.speed - 1.0) < 0.005) return;
      if (Math.abs(el.playbackRate - this.settings.speed) < 0.005) return;

      // Guard against runaway player rate-reset loops (max 3 corrections / second)
      const now = Date.now();
      const rec = this.rateRetryCounts.get(el) ?? { count: 0, windowStart: now };
      if (now - rec.windowStart > 1000) {
        rec.count = 0;
        rec.windowStart = now;
      }
      if (rec.count >= 3) return;
      rec.count += 1;
      this.rateRetryCounts.set(el, rec);

      this.applyPlaybackSpeedToElement(el);
    });
  }

  private tryAttachElement(el: HTMLMediaElement): void {
    if (this.attachedMap.has(el)) {
      this.corsDegradedSet.delete(el);
      return;
    }

    const sourceChildUrls: string[] = [];
    for (const child of el.querySelectorAll("source")) {
      const s = child.getAttribute("src");
      if (s) sourceChildUrls.push(s);
    }

    const decision = classifyMediaCorsSafety({
      currentSrc: el.currentSrc,
      src: el.getAttribute("src") ?? el.src,
      hasSrcObject: Boolean(el.srcObject),
      crossOrigin: el.getAttribute("crossorigin"),
      sourceChildUrls,
      pageOrigin: typeof location !== "undefined" ? location.origin : "",
    });

    if (decision.kind === "no-source") {
      return;
    }

    if (!decision.safeForWebAudio) {
      // Protect user audio from CORS zero-silencing: gracefully degrade to native volume/speed/A-B loop
      this.corsDegradedSet.add(el);
      this.applyNativeFallbackVolume(el);
      return;
    }

    this.corsDegradedSet.delete(el);
    const ctx = this.ensureAudioGraph();
    if (!ctx || !this.masterInput) return;

    try {
      const source = ctx.createMediaElementSource(el);
      source.connect(this.masterInput);
      this.attachedMap.set(el, { source, ctx });
      this.syncGraphToSettings();
      if (!el.paused) {
        this.resumeContextIfNeeded();
      }
    } catch {
      // Element already connected elsewhere or unsupported — fall back safely without throwing
      this.corsDegradedSet.add(el);
      this.applyNativeFallbackVolume(el);
    }
  }

  private applyNativeFallbackVolume(el: HTMLMediaElement): void {
    if (!this.corsDegradedSet.has(el)) return;
    try {
      el.muted = this.settings.muted || this.settings.volume === 0;
      el.volume = Math.min(1, Math.max(0, this.settings.volume / 100));
    } catch {
      // ignore read-only media errors
    }
  }

  private applyPlaybackSpeedToElement(el: HTMLMediaElement): void {
    const compat = el as MediaElementCompat;
    this.applyingRateGuard = true;
    try {
      if ("preservesPitch" in compat) compat.preservesPitch = true;
      if ("mozPreservesPitch" in compat) compat.mozPreservesPitch = true;
      if ("webkitPreservesPitch" in compat) compat.webkitPreservesPitch = true;
      if (Math.abs(el.playbackRate - this.settings.speed) >= 0.005) {
        el.playbackRate = this.settings.speed;
      }
    } catch {
      // ignore unsupported playbackRate ranges
    } finally {
      this.applyingRateGuard = false;
    }
  }

  private syncGraphToSettings(): void {
    for (const el of this.trackedElements) {
      this.applyPlaybackSpeedToElement(el);
      if (this.corsDegradedSet.has(el)) {
        this.applyNativeFallbackVolume(el);
      }
    }

    if (!this.ctx) return;
    const now = this.ctx.currentTime;

    this.pitchShifter?.setPitch(this.settings.semitones, this.settings.cents);

    if (this.eqBass) this.eqBass.gain.setTargetAtTime(this.settings.eq.bass, now, PARAM_TAU_SEC);
    if (this.eqMid) this.eqMid.gain.setTargetAtTime(this.settings.eq.mid, now, PARAM_TAU_SEC);
    if (this.eqTreble) this.eqTreble.gain.setTargetAtTime(this.settings.eq.treble, now, PARAM_TAU_SEC);

    if (this.stereoGate && this.monoGate) {
      this.stereoGate.gain.setTargetAtTime(this.settings.mono ? 0 : 1, now, PARAM_TAU_SEC);
      this.monoGate.gain.setTargetAtTime(this.settings.mono ? 1 : 0, now, PARAM_TAU_SEC);
    }

    if (this.volumeGain) {
      const targetGain = volumePercentToGain(this.settings.volume, this.settings.muted);
      this.volumeGain.gain.setTargetAtTime(targetGain, now, PARAM_TAU_SEC);
    }

    if (this.limiterWet && this.limiterDry) {
      this.limiterWet.gain.setTargetAtTime(this.settings.limiter ? 1 : 0, now, PARAM_TAU_SEC);
      this.limiterDry.gain.setTargetAtTime(this.settings.limiter ? 0 : 1, now, PARAM_TAU_SEC);
    }
  }

  private startMutationObserver(): void {
    if (typeof MutationObserver === "undefined" || !document.documentElement) return;
    this.observer = new MutationObserver((mutations) => {
      let needsScan = false;
      for (const m of mutations) {
        if (m.addedNodes.length > 0) {
          needsScan = true;
          break;
        }
      }
      if (needsScan) {
        this.scanAndBindAllMedia();
      }
    });
    this.observer.observe(document.documentElement, {
      childList: true,
      subtree: true,
    });
  }

  private getPrimaryMediaElement(): HTMLMediaElement | null {
    const candidates = Array.from(this.trackedElements).filter((el) => el.isConnected);
    if (candidates.length === 0) return null;

    // 1. Prefer actively playing media
    const playing = candidates.find((el) => !el.paused && !el.ended && el.readyState >= 2);
    if (playing) return playing;

    // 2. Prefer media with largest finite duration
    let best: HTMLMediaElement = candidates[0]!;
    let bestScore = Number.isFinite(best.duration) ? best.duration : -1;
    for (const el of candidates.slice(1)) {
      const dur = Number.isFinite(el.duration) ? el.duration : -1;
      if (dur > bestScore) {
        best = el;
        bestScore = dur;
      }
    }
    return best;
  }

  private updateAbTimer(): void {
    const shouldRun =
      this.abLoop.enabled && this.abLoop.aTime !== null && this.abLoop.bTime !== null;

    if (shouldRun && this.abTimer === null) {
      this.abTimer = window.setInterval(() => this.tickAbLoop(), 50);
    } else if (!shouldRun && this.abTimer !== null) {
      window.clearInterval(this.abTimer);
      this.abTimer = null;
    }
  }

  private tickAbLoop(): void {
    const primary = this.getPrimaryMediaElement();
    if (!primary) return;

    const next = reduceAbLoop(
      this.abLoop,
      { kind: "tick", ended: primary.ended },
      primary.currentTime,
      primary.duration,
    );
    this.abLoop = next.state;
    if (next.seekTo !== null) {
      try {
        primary.currentTime = next.seekTo;
        if (primary.ended) {
          primary.play().catch(() => {});
        }
      } catch {
        // ignore seek errors on live streams
      }
    }
  }

  applySettings(rawSettings: AudioSettings): MediaStatusSnapshot {
    this.settings = sanitizeAudioSettings(rawSettings);
    this.scanAndBindAllMedia();
    this.syncGraphToSettings();
    this.resumeContextIfNeeded();
    return this.getStatus();
  }

  handleAbAction(action: AbLoopAction): MediaStatusSnapshot {
    this.scanAndBindAllMedia();
    const primary = this.getPrimaryMediaElement();
    const cur = primary?.currentTime ?? 0;
    const dur = primary?.duration ?? 0;

    const res = reduceAbLoop(this.abLoop, action, cur, dur);
    this.abLoop = res.state;

    if (primary && res.seekTo !== null) {
      try {
        primary.currentTime = res.seekTo;
      } catch {
        // ignore seek failure on non-seekable streams
      }
    }

    this.updateAbTimer();
    return this.getStatus();
  }

  resetAll(): MediaStatusSnapshot {
    this.settings = cloneDefaultSettings();
    this.abLoop = createEmptyAbLoop();
    this.updateAbTimer();
    this.scanAndBindAllMedia();
    this.syncGraphToSettings();
    return this.getStatus();
  }

  getStatus(): MediaStatusSnapshot {
    this.scanAndBindAllMedia();

    let attachedCount = 0;
    let corsDegradedCount = 0;
    for (const el of this.trackedElements) {
      if (this.attachedMap.has(el)) attachedCount++;
      else if (this.corsDegradedSet.has(el)) corsDegradedCount++;
    }

    const primary = this.getPrimaryMediaElement();
    let meter = { rms: 0, peak: 0, db: -60, clipping: false, active: false };
    if (this.analyser && this.analyserBuf && this.ctx?.state === "running") {
      this.analyser.getFloatTimeDomainData(this.analyserBuf);
      meter = computeMeterLevels(this.analyserBuf);
    }

    return {
      mediaCount: this.trackedElements.size,
      attachedCount,
      corsDegradedCount,
      corsDegraded: corsDegradedCount > 0 && attachedCount === 0,
      playing: Boolean(primary && !primary.paused && !primary.ended),
      currentTime: primary && Number.isFinite(primary.currentTime) ? primary.currentTime : 0,
      duration: primary && Number.isFinite(primary.duration) ? primary.duration : 0,
      audioContextState: this.ctx?.state ?? "uninitialized",
      pitchActive: Boolean(this.pitchShifter?.isActive),
      abLoop: { ...this.abLoop },
      meter,
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.resetAll();
    this.disposed = true;
    if (this.abTimer !== null) {
      window.clearInterval(this.abTimer);
      this.abTimer = null;
    }
    this.observer?.disconnect();
    this.observer = null;
  }

  private installMessageListener(): void {
    const g = globalThis as Record<string, any>;
    const runtime = g.browser?.runtime ?? g.chrome?.runtime;
    if (!runtime?.onMessage?.addListener) return;

    runtime.onMessage.addListener(
      (
        message: RuntimeMessage,
        _sender: unknown,
        sendResponse: (res: RuntimeResponse) => void,
      ) => {
        if (!message || typeof message !== "object" || typeof message.type !== "string") {
          return false;
        }
        if (!message.type.startsWith("VOLPITCH_") || message.type.startsWith("VOLPITCH_BG_")) {
          return false;
        }

        try {
          switch (message.type) {
            case "VOLPITCH_PING":
              sendResponse({ ok: true, data: { alive: true, status: this.getStatus() } });
              return false;

            case "VOLPITCH_APPLY_SETTINGS":
              sendResponse({ ok: true, data: this.applySettings(message.settings) });
              return false;

            case "VOLPITCH_GET_STATUS":
              sendResponse({ ok: true, data: this.getStatus() });
              return false;

            case "VOLPITCH_RESET":
              sendResponse({ ok: true, data: this.resetAll() });
              return false;

            case "VOLPITCH_AB_ACTION":
              sendResponse({ ok: true, data: this.handleAbAction(message.action) });
              return false;

            case "VOLPITCH_DISPOSE":
              this.dispose();
              sendResponse({ ok: true });
              return false;

            default:
              return false;
          }
        } catch (err) {
          sendResponse({
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
          return false;
        }
      },
    );
  }
}

// Idempotent singleton initialization per isolated content-script world
const globalHolder = globalThis as Record<string, unknown>;
if (!globalHolder[CONTROLLER_GLOBAL_KEY]) {
  globalHolder[CONTROLLER_GLOBAL_KEY] = new VolPitchTabController();
}

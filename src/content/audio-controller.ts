/**
 * VolPitch On-Demand Content Audio Controller (`src/content/audio-controller.ts`).
 *
 * Bundled as a self-contained IIFE and dynamically injected ONLY when the user opens VolPitch,
 * triggers a shortcut, or visits a remembered hostname (zero idle overhead on normal tabs).
 *
 * Capabilities:
 * - Lazy Zero-Hijack Web Audio Attach: never creates an AudioContext or calls
 *   createMediaElementSource() while settings are flat default (volume=100, muted=false,
 *   pitch=0, eq=0/0/0, mono=false). Tracks media elements & predicts CORS safety non-invasively.
 * - Bit-Transparent Flat Reset: when reset to flat after engaging Web Audio, smoothly bypasses
 *   both the 4-phase pitch shifter and the DynamicsCompressorNode limiter.
 * - Discovers all <video>/<audio> across light DOM, open Shadow DOM, and MutationObserver additions.
 * - Tracks attached media elements in a WeakMap (never double-calls createMediaElementSource)
 *   and disconnects removed/detached DOM elements to prevent memory leaks on long SPA sessions.
 * - AbortController-backed listener lifecycle: `dispose()` removes ALL document & media listeners,
 *   disposes the pitch shifter while keeping any bound media audible via direct passthrough, and
 *   clears tracked sets + global handle cleanly.
 * - CORS Safety Guard: never silences unverified cross-origin direct media URLs; degrades cleanly
 *   to native volume/speed + A-B loop and reports honest status back to popup.
 * - Zero direct AudioParam.value mutations: all runtime updates use click-free `smoothAudioParam`.
 * - Multi-media primary selector prefers playing unmuted media over muted autoplay background videos.
 * - Playback speed (0.25x–4.00x) with preservesPitch=true and player reset resistance.
 * - A-B Loop Practice Engine with 50ms precision wrap-around and live-stream (`Infinity`) guard.
 */

import {
  AUDIO_PARAM_SMOOTH_TAU_SEC,
  classifyMediaCorsSafety,
  computeMeterLevels,
  createEmptyAbLoop,
  initAudioParam,
  isLiveMediaDuration,
  needsWebAudioProcessing,
  reconcileAbLoopForDuration,
  reduceAbLoop,
  sanitizeAbLoopAction,
  selectPrimaryMediaIndex,
  shouldEngageLimiter,
  smoothAudioParam,
  volumePercentToGain,
} from "../audio/dsp-math.js";
import { FourPhasePitchShifter } from "../audio/pitch-shifter.js";
import { cloneDefaultSettings, sanitizeAudioSettings } from "../shared/presets.js";
import { isTrustedRuntimeSender } from "../shared/storage.js";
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
  connectedToMaster: boolean;
}

interface AbLoopOwner {
  element: HTMLMediaElement;
  currentSrc: string;
  src: string;
  srcObject: MediaProvider | null;
}

interface MediaElementCompat extends HTMLMediaElement {
  mozPreservesPitch?: boolean;
  webkitPreservesPitch?: boolean;
}

export const CONTROLLER_GLOBAL_KEY = "__volpitchAudioControllerV1";

export class VolPitchTabController {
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
  private readonly observedShadowRoots = new WeakSet<ShadowRoot>();
  private readonly corsSafeSet = new WeakSet<HTMLMediaElement>();
  private readonly corsDegradedSet = new WeakSet<HTMLMediaElement>();
  private readonly corsFallbackTouched = new WeakSet<HTMLMediaElement>();
  private readonly corsFallbackOriginals = new WeakMap<
    HTMLMediaElement,
    { volume: number; muted: boolean }
  >();
  private readonly rateRetryCounts = new WeakMap<
    HTMLMediaElement,
    { count: number; windowStart: number }
  >();
  private readonly trackedElements = new Set<HTMLMediaElement>();
  private readonly listenerAbort = new AbortController();

  private settings: AudioSettings = cloneDefaultSettings();
  private abLoop: AbLoopState = createEmptyAbLoop();
  private abOwner: AbLoopOwner | null = null;
  private abTimer: number | null = null;
  private observer: MutationObserver | null = null;
  private scanScheduled = false;
  private applyingRateGuard = false;
  private graphEngaged = false;
  private speedEngaged = false;
  private disposed = false;

  private readonly onUserGestureResume = () => {
    this.resumeContextIfNeeded();
  };

  private runtimeListener:
    | ((
        message: RuntimeMessage,
        sender: { id?: string; url?: string } | undefined,
        sendResponse: (res: RuntimeResponse) => void,
      ) => boolean)
    | null = null;

  constructor() {
    this.scanAndBindAllMedia();
    this.startMutationObserver();
    this.installGestureResumeListeners();
    this.installMessageListener();
  }

  private ensureAudioGraph(): AudioContext | null {
    if (this.ctx) return this.ctx;
    const AudioCtxCtor =
      globalThis.AudioContext ?? (globalThis as Record<string, any>).webkitAudioContext;
    if (typeof AudioCtxCtor !== "function") return null;

    const ctx: AudioContext = new AudioCtxCtor();
    const now = ctx.currentTime;

    const masterInput = ctx.createGain();
    initAudioParam(masterInput.gain, 1, now);

    const pitchShifter = new FourPhasePitchShifter(ctx);

    const eqBass = ctx.createBiquadFilter();
    eqBass.type = "lowshelf";
    initAudioParam(eqBass.frequency, 120, now);
    initAudioParam(eqBass.gain, 0, now);

    const eqMid = ctx.createBiquadFilter();
    eqMid.type = "peaking";
    initAudioParam(eqMid.frequency, 1000, now);
    initAudioParam(eqMid.Q, 1.0, now);
    initAudioParam(eqMid.gain, 0, now);

    const eqTreble = ctx.createBiquadFilter();
    eqTreble.type = "highshelf";
    initAudioParam(eqTreble.frequency, 6000, now);
    initAudioParam(eqTreble.gain, 0, now);

    // Click-free Stereo vs Mono (0.5 * (L + R)) parallel crossfade
    const stereoGate = ctx.createGain();
    initAudioParam(stereoGate.gain, 1, now);

    const monoSum = ctx.createGain();
    initAudioParam(monoSum.gain, 1, now);
    monoSum.channelCount = 1;
    monoSum.channelCountMode = "explicit";
    monoSum.channelInterpretation = "speakers";

    const monoGate = ctx.createGain();
    initAudioParam(monoGate.gain, 0, now);

    const volumeGain = ctx.createGain();
    initAudioParam(volumeGain.gain, 1, now);

    // Soft Limiter preventing harsh digital clipping at up to 600% volume boost
    const limiter = ctx.createDynamicsCompressor();
    initAudioParam(limiter.threshold, -1, now);
    initAudioParam(limiter.knee, 6, now);
    initAudioParam(limiter.ratio, 12, now);
    initAudioParam(limiter.attack, 0.003, now);
    initAudioParam(limiter.release, 0.05, now);

    // Start dry (bit-transparent); syncGraphToSettings smoothly engages limiter when boosting
    const limiterWet = ctx.createGain();
    initAudioParam(limiterWet.gain, 0, now);

    const limiterDry = ctx.createGain();
    initAudioParam(limiterDry.gain, 1, now);

    const analyser = ctx.createAnalyser();
    analyser.fftSize = 256;
    analyser.smoothingTimeConstant = 0.72;

    // Connect master DSP chain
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
        // Browser may require a direct user gesture; retried automatically on next play/control event
      });
    }
  }

  private installGestureResumeListeners(): void {
    if (typeof document === "undefined") return;
    const { signal } = this.listenerAbort;
    document.addEventListener("pointerdown", this.onUserGestureResume, { passive: true, signal });
    document.addEventListener("keydown", this.onUserGestureResume, { passive: true, signal });
  }

  private collectMediaElements(
    root: Document | ShadowRoot | Element,
    out: Set<HTMLMediaElement>,
  ): void {
    if (typeof HTMLMediaElement !== "undefined" && root instanceof HTMLMediaElement) {
      out.add(root);
    }
    if ("querySelectorAll" in root) {
      const media = root.querySelectorAll("video, audio");
      for (const node of media) {
        if (typeof HTMLMediaElement === "undefined" || node instanceof HTMLMediaElement) {
          out.add(node as HTMLMediaElement);
        }
      }
      // Penetrate open Shadow DOM trees and observe future dynamic mutations inside them
      const all = root.querySelectorAll("*");
      for (const el of all) {
        if (el.shadowRoot) {
          if (this.observer && !this.observedShadowRoots.has(el.shadowRoot)) {
            try {
              this.observer.observe(el.shadowRoot, { childList: true, subtree: true });
              this.observedShadowRoots.add(el.shadowRoot);
            } catch {
              // ignore non-observable shadow root
            }
          }
          this.collectMediaElements(el.shadowRoot, out);
        }
      }
    }
  }

  private pruneDisconnectedMedia(): void {
    for (const el of Array.from(this.trackedElements)) {
      if (!el.isConnected) {
        const attached = this.attachedMap.get(el);
        if (attached?.connectedToMaster) {
          try {
            attached.source.disconnect();
          } catch {
            // ignore disconnect failure on already-unmounted node
          }
          attached.connectedToMaster = false;
        }
        this.corsSafeSet.delete(el);
        this.corsDegradedSet.delete(el);
        this.corsFallbackTouched.delete(el);
        this.corsFallbackOriginals.delete(el);
        this.trackedElements.delete(el);
      }
    }
  }

  private scanAndBindAllMedia(): void {
    if (this.disposed) return;

    this.pruneDisconnectedMedia();

    const found = new Set<HTMLMediaElement>();
    if (typeof document !== "undefined") {
      this.collectMediaElements(document, found);
    }

    const shouldAttachWebAudio = this.graphEngaged || needsWebAudioProcessing(this.settings);
    if (shouldAttachWebAudio) {
      this.graphEngaged = true;
    }

    for (const el of found) {
      if (!el.isConnected) continue;
      this.trackedElements.add(el);
      this.bindElementLifecycle(el);
      this.classifyOrAttachElement(el, shouldAttachWebAudio);
      if (this.speedEngaged) {
        this.applyPlaybackSpeedToElement(el);
      }
    }

    this.reconcileAbLoopWithPrimary(this.getPrimaryMediaElement());
  }

  private scheduleScan(): void {
    if (this.scanScheduled || this.disposed) return;
    this.scanScheduled = true;
    queueMicrotask(() => {
      this.scanScheduled = false;
      this.scanAndBindAllMedia();
    });
  }

  private bindElementLifecycle(el: HTMLMediaElement): void {
    if (this.observedSet.has(el)) return;
    this.observedSet.add(el);

    const { signal } = this.listenerAbort;
    const onMediaReady = () => {
      if (this.disposed || !el.isConnected) return;
      this.trackedElements.add(el);
      const shouldAttach = this.graphEngaged || needsWebAudioProcessing(this.settings);
      if (shouldAttach) {
        this.graphEngaged = true;
      }
      this.classifyOrAttachElement(el, shouldAttach);
      if (this.speedEngaged) {
        this.applyPlaybackSpeedToElement(el);
      }
      if (this.graphEngaged) {
        this.resumeContextIfNeeded();
      }
      if (this.hasAbLoopState()) {
        this.reconcileAbLoopWithPrimary(this.getPrimaryMediaElement());
      }
    };

    el.addEventListener("loadedmetadata", onMediaReady, { signal });
    el.addEventListener("play", onMediaReady, { signal });
    el.addEventListener("playing", onMediaReady, { signal });

    el.addEventListener(
      "emptied",
      () => {
        if (this.disposed) return;
        if (this.abOwner?.element === el) {
          this.clearAbLoop();
        }
      },
      { signal },
    );

    el.addEventListener(
      "durationchange",
      () => {
        if (this.disposed) return;
        if (this.hasAbLoopState()) {
          this.reconcileAbLoopWithPrimary(this.getPrimaryMediaElement());
        }
      },
      { signal },
    );

    el.addEventListener(
      "ratechange",
      () => {
        if (this.disposed || this.applyingRateGuard) return;
        if (!this.speedEngaged || Math.abs(this.settings.speed - 1.0) < 0.005) return;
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
      },
      { signal },
    );
  }

  private classifyOrAttachElement(el: HTMLMediaElement, shouldAttachWebAudio: boolean): void {
    const existing = this.attachedMap.get(el);
    if (existing) {
      if (!existing.connectedToMaster && this.masterInput && existing.ctx === this.ctx) {
        try {
          existing.source.connect(this.masterInput);
          existing.connectedToMaster = true;
        } catch {
          // ignore reconnect failure if AudioContext was closed externally
        }
      }
      this.corsSafeSet.add(el);
      this.corsDegradedSet.delete(el);
      if (existing.connectedToMaster && !el.paused) {
        this.resumeContextIfNeeded();
      }
      return;
    }

    const sourceChildUrls: string[] = [];
    if (typeof el.querySelectorAll === "function") {
      for (const child of el.querySelectorAll("source")) {
        const s = child.getAttribute("src");
        if (s) sourceChildUrls.push(s);
      }
    }

    const decision = classifyMediaCorsSafety({
      currentSrc: el.currentSrc,
      src: typeof el.getAttribute === "function" ? (el.getAttribute("src") ?? el.src) : el.src,
      hasSrcObject: Boolean(el.srcObject),
      crossOrigin: typeof el.getAttribute === "function" ? el.getAttribute("crossorigin") : null,
      sourceChildUrls,
      pageOrigin: typeof location !== "undefined" ? location.origin : "",
    });

    if (decision.kind === "no-source") {
      this.corsSafeSet.delete(el);
      this.corsDegradedSet.delete(el);
      this.restoreNativeFallbackVolume(el);
      return;
    }

    if (!decision.safeForWebAudio) {
      // Predict CORS safety non-invasively; only adjust native volume once user modifies DSP settings
      this.corsSafeSet.delete(el);
      this.corsDegradedSet.add(el);
      if (shouldAttachWebAudio) {
        this.applyNativeFallbackVolume(el);
      }
      return;
    }

    this.corsDegradedSet.delete(el);
    this.corsSafeSet.add(el);
    this.restoreNativeFallbackVolume(el);

    // Lazy Zero-Hijack: stay completely untouched until user engages a Web Audio DSP control!
    if (!shouldAttachWebAudio) {
      return;
    }

    const ctx = this.ensureAudioGraph();
    if (!ctx || !this.masterInput) return;

    try {
      const source = ctx.createMediaElementSource(el);
      source.connect(this.masterInput);
      this.attachedMap.set(el, { source, ctx, connectedToMaster: true });
      this.syncGraphToSettings();
      if (!el.paused) {
        this.resumeContextIfNeeded();
      }
    } catch {
      // Element already connected elsewhere or unsupported — fall back safely without throwing
      this.corsSafeSet.delete(el);
      this.corsDegradedSet.add(el);
      this.applyNativeFallbackVolume(el);
    }
  }

  private applyNativeFallbackVolume(el: HTMLMediaElement): void {
    if (!this.corsDegradedSet.has(el)) return;
    try {
      if (!this.corsFallbackOriginals.has(el)) {
        this.corsFallbackOriginals.set(el, {
          volume: Number.isFinite(el.volume) ? Math.min(1, Math.max(0, el.volume)) : 1,
          muted: Boolean(el.muted),
        });
      }
      this.corsFallbackTouched.add(el);
      el.muted = this.settings.muted || this.settings.volume === 0;
      el.volume = Math.min(1, Math.max(0, this.settings.volume / 100));
    } catch {
      // ignore read-only media errors
    }
  }

  private restoreNativeFallbackVolume(el: HTMLMediaElement): void {
    if (!this.corsFallbackTouched.has(el)) return;
    const orig = this.corsFallbackOriginals.get(el);
    try {
      el.muted = orig ? orig.muted : false;
      el.volume = orig ? orig.volume : 1;
    } catch {
      // ignore read-only media errors
    }
    this.corsFallbackTouched.delete(el);
    this.corsFallbackOriginals.delete(el);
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
    const dspActive = needsWebAudioProcessing(this.settings);
    for (const el of this.trackedElements) {
      if (this.speedEngaged) {
        this.applyPlaybackSpeedToElement(el);
      }
      if (this.corsDegradedSet.has(el) && (dspActive || this.corsFallbackTouched.has(el))) {
        this.applyNativeFallbackVolume(el);
      }
    }

    if (!this.ctx) return;
    const now = this.ctx.currentTime;

    this.pitchShifter?.setPitch(this.settings.semitones, this.settings.cents);

    if (this.eqBass) {
      smoothAudioParam(this.eqBass.gain, this.settings.eq.bass, now, AUDIO_PARAM_SMOOTH_TAU_SEC);
    }
    if (this.eqMid) {
      smoothAudioParam(this.eqMid.gain, this.settings.eq.mid, now, AUDIO_PARAM_SMOOTH_TAU_SEC);
    }
    if (this.eqTreble) {
      smoothAudioParam(
        this.eqTreble.gain,
        this.settings.eq.treble,
        now,
        AUDIO_PARAM_SMOOTH_TAU_SEC,
      );
    }

    if (this.stereoGate && this.monoGate) {
      smoothAudioParam(this.stereoGate.gain, this.settings.mono ? 0 : 1, now, AUDIO_PARAM_SMOOTH_TAU_SEC);
      smoothAudioParam(this.monoGate.gain, this.settings.mono ? 1 : 0, now, AUDIO_PARAM_SMOOTH_TAU_SEC);
    }

    if (this.volumeGain) {
      const targetGain = volumePercentToGain(this.settings.volume, this.settings.muted);
      smoothAudioParam(this.volumeGain.gain, targetGain, now, AUDIO_PARAM_SMOOTH_TAU_SEC);
    }

    // Transparent flat bypass: engage DynamicsCompressorNode ONLY when limiter is on AND boosting
    if (this.limiterWet && this.limiterDry) {
      const engageLimiter = shouldEngageLimiter(this.settings);
      smoothAudioParam(
        this.limiterWet.gain,
        engageLimiter ? 1 : 0,
        now,
        AUDIO_PARAM_SMOOTH_TAU_SEC,
      );
      smoothAudioParam(
        this.limiterDry.gain,
        engageLimiter ? 0 : 1,
        now,
        AUDIO_PARAM_SMOOTH_TAU_SEC,
      );
    }
  }

  private startMutationObserver(): void {
    if (typeof MutationObserver === "undefined" || !document.documentElement) return;
    this.observer = new MutationObserver((mutations) => {
      for (const m of mutations) {
        if (m.addedNodes.length > 0 || m.removedNodes.length > 0) {
          this.scheduleScan();
          break;
        }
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

    // Keep an actively playing, unmuted A-B loop owner pinned across transient seek readyState dips
    if (this.hasAbLoopState() && this.abOwner) {
      const ownerEl = this.abOwner.element;
      if (
        ownerEl.isConnected &&
        candidates.includes(ownerEl) &&
        !ownerEl.paused &&
        !ownerEl.ended &&
        !ownerEl.muted &&
        ownerEl.volume > 0 &&
        !this.hasAbOwnerSourceChanged(ownerEl, this.abOwner)
      ) {
        return ownerEl;
      }
    }

    const infos = candidates.map((el) => {
      let areaPx = 0;
      if (typeof HTMLVideoElement !== "undefined" && el instanceof HTMLVideoElement) {
        const rect = el.getBoundingClientRect();
        areaPx = Math.max(0, rect.width) * Math.max(0, rect.height);
      }
      return {
        paused: el.paused,
        ended: el.ended,
        muted: el.muted,
        volume: el.volume,
        readyState: el.readyState,
        duration: el.duration,
        areaPx,
      };
    });

    const idx = selectPrimaryMediaIndex(infos);
    return idx >= 0 ? (candidates[idx] ?? null) : null;
  }

  private hasAbLoopState(): boolean {
    return (
      this.abLoop.aTime !== null ||
      this.abLoop.bTime !== null ||
      this.abLoop.enabled ||
      this.abLoop.loopCount > 0
    );
  }

  private readMediaSourcePair(el: HTMLMediaElement): {
    currentSrc: string;
    src: string;
    srcObject: MediaProvider | null;
  } {
    const currentSrc = typeof el.currentSrc === "string" ? el.currentSrc.trim() : "";
    const attrSrc = typeof el.getAttribute === "function" ? el.getAttribute("src") : null;
    const propSrc = typeof el.src === "string" ? el.src : "";
    const src = (propSrc || attrSrc || "").trim();
    return {
      currentSrc,
      src,
      srcObject: el.srcObject ?? null,
    };
  }

  private captureAbOwner(el: HTMLMediaElement): AbLoopOwner {
    const pair = this.readMediaSourcePair(el);
    return {
      element: el,
      currentSrc: pair.currentSrc,
      src: pair.src,
      srcObject: pair.srcObject,
    };
  }

  private hasAbOwnerSourceChanged(el: HTMLMediaElement, owner: AbLoopOwner): boolean {
    const now = this.readMediaSourcePair(el);
    if (now.srcObject !== owner.srcObject) return true;
    if (owner.currentSrc && now.currentSrc && now.currentSrc !== owner.currentSrc) return true;
    if (owner.src && now.src && now.src !== owner.src) return true;
    if ((owner.currentSrc || owner.src) && !now.currentSrc && !now.src && !now.srcObject) {
      return true;
    }
    return false;
  }

  private clearAbLoop(): void {
    this.abLoop = createEmptyAbLoop();
    this.abOwner = null;
    this.updateAbTimer();
  }

  private reconcileAbLoopWithPrimary(primary: HTMLMediaElement | null): void {
    if (!this.hasAbLoopState()) {
      this.abOwner = null;
      this.updateAbTimer();
      return;
    }

    if (!primary) {
      this.clearAbLoop();
      return;
    }

    if (this.abOwner) {
      if (!this.abOwner.element.isConnected || primary !== this.abOwner.element) {
        this.clearAbLoop();
        return;
      }
      if (this.hasAbOwnerSourceChanged(primary, this.abOwner)) {
        this.clearAbLoop();
        return;
      }
      const nowPair = this.readMediaSourcePair(primary);
      if (!this.abOwner.currentSrc && nowPair.currentSrc) {
        this.abOwner.currentSrc = nowPair.currentSrc;
      }
      if (!this.abOwner.src && nowPair.src) {
        this.abOwner.src = nowPair.src;
      }
    } else {
      this.abOwner = this.captureAbOwner(primary);
    }

    const reconciled = reconcileAbLoopForDuration(this.abLoop, primary.duration);
    if (reconciled.changed) {
      this.abLoop = reconciled.state;
      if (!this.hasAbLoopState()) {
        this.abOwner = null;
      }
      this.updateAbTimer();
    }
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
    if (this.disposed) {
      this.clearAbLoop();
      return;
    }
    this.pruneDisconnectedMedia();
    const primary = this.getPrimaryMediaElement();
    this.reconcileAbLoopWithPrimary(primary);
    if (!primary || !this.abLoop.enabled) return;

    const next = reduceAbLoop(
      this.abLoop,
      { kind: "tick", ended: primary.ended },
      primary.currentTime,
      primary.duration,
    );
    this.abLoop = next.state;
    if (!this.hasAbLoopState()) {
      this.abOwner = null;
      this.updateAbTimer();
      return;
    }
    if (next.seekTo !== null) {
      try {
        primary.currentTime = next.seekTo;
        if (primary.ended) {
          primary.play().catch(() => {});
        }
      } catch {
        // ignore seek errors on non-seekable streams
      }
    }
  }

  applySettings(rawSettings: AudioSettings): MediaStatusSnapshot {
    const prevSpeed = this.settings.speed;
    this.settings = sanitizeAudioSettings(rawSettings);
    if (needsWebAudioProcessing(this.settings)) {
      this.graphEngaged = true;
    }
    if (Math.abs(this.settings.speed - 1.0) >= 0.005) {
      this.speedEngaged = true;
    }
    if (Math.abs(this.settings.speed - prevSpeed) >= 0.005) {
      for (const el of this.trackedElements) {
        this.rateRetryCounts.delete(el);
      }
    }
    this.scanAndBindAllMedia();
    this.syncGraphToSettings();
    if (Math.abs(this.settings.speed - 1.0) < 0.005) {
      this.speedEngaged = false;
    }
    if (this.graphEngaged) {
      this.resumeContextIfNeeded();
    }
    return this.getStatus();
  }

  handleAbAction(rawAction: AbLoopAction): MediaStatusSnapshot {
    const action = sanitizeAbLoopAction(rawAction);
    if (!action) return this.getStatus();

    if (action.kind === "clear") {
      this.clearAbLoop();
      return this.getStatus();
    }

    this.scanAndBindAllMedia();
    const primary = this.getPrimaryMediaElement();
    this.reconcileAbLoopWithPrimary(primary);

    if (!primary) {
      this.clearAbLoop();
      return this.getStatus();
    }

    const cur = primary.currentTime;
    const dur = primary.duration;

    const res = reduceAbLoop(this.abLoop, action, cur, dur);
    this.abLoop = res.state;
    this.abOwner = this.hasAbLoopState() ? this.captureAbOwner(primary) : null;

    if (res.seekTo !== null && !isLiveMediaDuration(primary.duration)) {
      try {
        primary.currentTime = res.seekTo;
      } catch {
        // ignore seek failure on non-seekable streams
      }
    }

    this.updateAbTimer();
    if (this.graphEngaged) {
      this.resumeContextIfNeeded();
    }
    return this.getStatus();
  }

  resetAll(): MediaStatusSnapshot {
    const wasSpeedEngaged = this.speedEngaged;
    this.settings = cloneDefaultSettings();
    this.clearAbLoop();
    this.scanAndBindAllMedia();
    if (wasSpeedEngaged) {
      for (const el of this.trackedElements) {
        this.applyPlaybackSpeedToElement(el);
      }
      this.speedEngaged = false;
    }
    this.syncGraphToSettings();
    for (const el of this.trackedElements) {
      this.corsFallbackTouched.delete(el);
      this.corsFallbackOriginals.delete(el);
    }
    return this.getStatus();
  }

  getStatus(): MediaStatusSnapshot {
    this.scanAndBindAllMedia();

    let attachedCount = 0;
    let eligibleSafeCount = 0;
    let corsDegradedCount = 0;
    for (const el of this.trackedElements) {
      const attached = this.attachedMap.get(el);
      if (attached?.connectedToMaster) {
        attachedCount++;
        eligibleSafeCount++;
      } else if (this.corsSafeSet.has(el)) {
        eligibleSafeCount++;
      } else if (this.corsDegradedSet.has(el)) {
        corsDegradedCount++;
      }
    }

    const primary = this.getPrimaryMediaElement();
    this.reconcileAbLoopWithPrimary(primary);
    const isLiveStream = Boolean(primary && isLiveMediaDuration(primary.duration));

    let meter = { rms: 0, peak: 0, db: -60, clipping: false, active: false };
    if (this.analyser && this.analyserBuf && this.ctx?.state === "running") {
      this.analyser.getFloatTimeDomainData(this.analyserBuf);
      meter = computeMeterLevels(this.analyserBuf);
    }

    return {
      mediaCount: this.trackedElements.size,
      attachedCount,
      corsDegradedCount,
      corsDegraded: corsDegradedCount > 0 && eligibleSafeCount === 0,
      playing: Boolean(primary && !primary.paused && !primary.ended),
      isLiveStream,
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
    this.listenerAbort.abort();

    if (this.abTimer !== null) {
      window.clearInterval(this.abTimer);
      this.abTimer = null;
    }
    this.observer?.disconnect();
    this.observer = null;

    const g = globalThis as Record<string, any>;
    const runtime = g.browser?.runtime ?? g.chrome?.runtime;
    if (this.runtimeListener && runtime?.onMessage?.removeListener) {
      try {
        runtime.onMessage.removeListener(this.runtimeListener);
      } catch {
        // ignore listener removal failure during teardown
      }
    }
    this.runtimeListener = null;

    let hasBoundConnectedMedia = false;
    for (const el of this.trackedElements) {
      if (el.isConnected && Boolean(this.attachedMap.get(el)?.connectedToMaster)) {
        hasBoundConnectedMedia = true;
        break;
      }
    }

    if (this.ctx) {
      if (hasBoundConnectedMedia && this.masterInput) {
        // Keep previously captured <video>/<audio> audible via 0ms direct passthrough while freeing DSP!
        try {
          this.masterInput.connect(this.ctx.destination);
          if (this.pitchShifter) {
            try {
              this.masterInput.disconnect(this.pitchShifter.input);
            } catch {
              this.masterInput.disconnect();
              this.masterInput.connect(this.ctx.destination);
            }
          }
        } catch {
          // ignore disconnect errors during teardown
        }
      }

      this.pitchShifter?.dispose();
      this.pitchShifter = null;

      for (const node of [
        this.eqBass,
        this.eqMid,
        this.eqTreble,
        this.stereoGate,
        this.monoSum,
        this.monoGate,
        this.volumeGain,
        this.limiter,
        this.limiterWet,
        this.limiterDry,
        this.analyser,
      ]) {
        try {
          node?.disconnect();
        } catch {
          // ignore disconnect errors
        }
      }

      if (!hasBoundConnectedMedia) {
        try {
          this.masterInput?.disconnect();
        } catch {
          // ignore disconnect errors
        }
        this.ctx.close?.().catch(() => {});
        this.ctx = null;
        this.masterInput = null;
      }

      this.eqBass = null;
      this.eqMid = null;
      this.eqTreble = null;
      this.stereoGate = null;
      this.monoSum = null;
      this.monoGate = null;
      this.volumeGain = null;
      this.limiter = null;
      this.limiterWet = null;
      this.limiterDry = null;
      this.analyser = null;
      this.analyserBuf = null;
    }

    this.trackedElements.clear();
    const holder = globalThis as Record<string, unknown>;
    if (holder[CONTROLLER_GLOBAL_KEY] === this) {
      delete holder[CONTROLLER_GLOBAL_KEY];
    }
  }

  private installMessageListener(): void {
    const g = globalThis as Record<string, any>;
    const runtime = g.browser?.runtime ?? g.chrome?.runtime;
    if (!runtime?.onMessage?.addListener) return;

    this.runtimeListener = (
      message: RuntimeMessage,
      sender: { id?: string; url?: string } | undefined,
      sendResponse: (res: RuntimeResponse) => void,
    ) => {
      if (this.disposed) return false;
      if (!isTrustedRuntimeSender(sender, runtime.id, false)) {
        return false;
      }
      if (!message || typeof message !== "object" || typeof message.type !== "string") {
        return false;
      }
      if (!message.type.startsWith("VOLPITCH_") || message.type.startsWith("VOLPITCH_BG_")) {
        return false;
      }

      try {
        switch (message.type) {
          case "VOLPITCH_PING":
            sendResponse({
              ok: true,
              data: {
                alive: true,
                status: this.getStatus(),
                settings: { ...this.settings, eq: { ...this.settings.eq } },
              },
            });
            return false;

          case "VOLPITCH_APPLY_SETTINGS":
            sendResponse({ ok: true, data: this.applySettings(message.settings) });
            return false;

          case "VOLPITCH_GET_STATUS":
            if (this.graphEngaged) {
              this.resumeContextIfNeeded();
            }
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
    };

    runtime.onMessage.addListener(this.runtimeListener);
  }
}

// Idempotent singleton initialization per isolated content-script world (browser pages only)
const globalHolder = globalThis as Record<string, unknown>;
if (typeof document !== "undefined" && !globalHolder[CONTROLLER_GLOBAL_KEY]) {
  globalHolder[CONTROLLER_GLOBAL_KEY] = new VolPitchTabController();
}

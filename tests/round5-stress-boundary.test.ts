import assert from "node:assert/strict";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  AB_MIN_GAP_SEC,
  PITCH_BASE_DELAY_SEC,
  PITCH_BUFFER_LENGTH,
  PITCH_MAX_DELAY_SEC,
  PITCH_WINDOW_SEC,
  clampCents,
  clampSemitones,
  computePitchModulation,
  createEmptyAbLoop,
  evaluatePitchTransitionDelayBounds,
  hann4PhaseSum,
  reconcileAbLoopForDuration,
  reduceAbLoop,
  sanitizeAbLoopAction,
  sanitizeAbLoopState,
  selectPrimaryMediaIndex,
  smoothAudioParam,
} from "../src/audio/dsp-math.js";
import { FourPhasePitchShifter } from "../src/audio/pitch-shifter.js";
import {
  POLL_RECOVER_COOLDOWN_MS,
  createPollStatusRecoverer,
} from "../src/background/background.js";
import { CONTROLLER_GLOBAL_KEY, VolPitchTabController } from "../src/content/audio-controller.js";
import { cloneDefaultSettings, sanitizeAudioSettings } from "../src/shared/presets.js";
import {
  MAX_SAVED_SITES,
  SITE_PROFILES_STORAGE_KEY,
  UI_PREFS_STORAGE_KEY,
  createKeyedSerialQueue,
  loadAllSiteProfiles,
  loadUiPreferences,
  normalizeHostname,
  parseSiteProfilesMap,
  parseTabSessionMap,
  removeSiteProfile,
  saveSiteProfile,
  serializeSiteProfilesMap,
} from "../src/shared/storage.js";
import type {
  AbLoopState,
  AudioSettings,
  MediaStatusSnapshot,
  SiteProfile,
} from "../src/shared/types.js";

/* eslint-disable @typescript-eslint/no-explicit-any */

// ============================================================================
// Deterministic PRNG & Strict Web Audio / DOM Test Harness
// ============================================================================

function createMulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface StrictParamStats {
  scheduledCalls: number;
  directWrites: number;
  nonFiniteArgs: number;
}

function createStrictFakeAudioParam(initial: number, stats: StrictParamStats): any {
  let current = initial;
  const assertFinite = (v: number, label: string) => {
    if (!Number.isFinite(v)) {
      stats.nonFiniteArgs += 1;
      throw new Error(`Non-finite AudioParam argument in ${label}: ${v}`);
    }
  };
  return {
    get value() {
      return current;
    },
    set value(_v: number) {
      stats.directWrites += 1;
      throw new Error("Forbidden direct AudioParam .value = mutation detected");
    },
    setValueAtTime(v: number, t: number) {
      assertFinite(v, "setValueAtTime.value");
      assertFinite(t, "setValueAtTime.time");
      current = v;
      stats.scheduledCalls += 1;
    },
    setTargetAtTime(v: number, t: number, tau: number) {
      assertFinite(v, "setTargetAtTime.target");
      assertFinite(t, "setTargetAtTime.startTime");
      assertFinite(tau, "setTargetAtTime.timeConstant");
      if (tau <= 0) {
        throw new Error(`Non-positive timeConstant in setTargetAtTime: ${tau}`);
      }
      current = v;
      stats.scheduledCalls += 1;
    },
    cancelScheduledValues(t: number) {
      assertFinite(t, "cancelScheduledValues.time");
      stats.scheduledCalls += 1;
    },
    cancelAndHoldAtTime(t: number) {
      assertFinite(t, "cancelAndHoldAtTime.time");
      stats.scheduledCalls += 1;
    },
  };
}

class StrictFakeAudioNode {
  readonly kind: string;
  readonly connections = new Set<any>();

  constructor(kind: string) {
    this.kind = kind;
  }

  connect(dest: any) {
    this.connections.add(dest);
    return dest;
  }

  disconnect(dest?: any) {
    if (dest !== undefined) {
      this.connections.delete(dest);
    } else {
      this.connections.clear();
    }
  }
}

interface FakeListener {
  type: string;
  fn: () => void;
  signal?: AbortSignal;
}

function createStressMediaElement(opts: {
  src: string;
  currentSrc?: string;
  paused?: boolean;
  ended?: boolean;
  muted?: boolean;
  volume?: number;
  readyState?: number;
  duration?: number;
  currentTime?: number;
  crossOrigin?: string | null;
  srcObject?: any;
}) {
  const listeners: FakeListener[] = [];
  const el: any = {
    isConnected: true,
    currentSrc: opts.currentSrc ?? opts.src,
    src: opts.src,
    srcObject: opts.srcObject ?? null,
    paused: opts.paused ?? false,
    ended: opts.ended ?? false,
    muted: opts.muted ?? false,
    volume: opts.volume ?? 1,
    readyState: opts.readyState ?? 4,
    duration: opts.duration ?? 120,
    currentTime: opts.currentTime ?? 0,
    playbackRate: 1.0,
    preservesPitch: true,
    seekHistory: [] as number[],
    playCalls: 0,
    _listeners: listeners,
    getAttribute(name: string) {
      if (name === "src") return el.src;
      if (name === "crossorigin") return opts.crossOrigin ?? null;
      return null;
    },
    querySelectorAll() {
      return [];
    },
    addEventListener(type: string, fn: () => void, options?: { signal?: AbortSignal }) {
      listeners.push({ type, fn, signal: options?.signal });
    },
    dispatch(type: string) {
      for (const l of listeners) {
        if (l.type === type && !l.signal?.aborted) {
          l.fn();
        }
      }
    },
    play() {
      el.playCalls += 1;
      el.paused = false;
      el.ended = false;
      return Promise.resolve();
    },
  };
  let curTimeVal = opts.currentTime ?? 0;
  Object.defineProperty(el, "currentTime", {
    get() {
      return curTimeVal;
    },
    set(v: number) {
      curTimeVal = v;
      el.seekHistory.push(v);
    },
    enumerable: true,
    configurable: true,
  });
  return el;
}

interface StressEnv {
  audioCtxInstances: any[];
  paramStats: StrictParamStats;
  activeIntervals: Map<number, () => void>;
  triggerAllIntervals: () => void;
  restore: () => void;
}

function installStressBrowserEnv(
  mediaElements: any[],
  options: { origin?: string; sampleRate?: number } = {},
): StressEnv {
  const g = globalThis as Record<string, any>;
  const saved = {
    document: g.document,
    location: g.location,
    window: g.window,
    AudioContext: g.AudioContext,
    MutationObserver: g.MutationObserver,
    chrome: g.chrome,
    browser: g.browser,
  };

  const audioCtxInstances: any[] = [];
  const paramStats: StrictParamStats = {
    scheduledCalls: 0,
    directWrites: 0,
    nonFiniteArgs: 0,
  };
  const activeIntervals = new Map<number, () => void>();
  let nextTimerId = 1;
  const targetSampleRate = options.sampleRate ?? 48_000;

  class StrictFakeAudioContext {
    state = "running";
    currentTime = 1.0;
    sampleRate = targetSampleRate;
    destination = new StrictFakeAudioNode("destination");
    closed = false;
    gains: any[] = [];
    bufferSources: any[] = [];
    mediaSources: any[] = [];
    private readonly boundElements = new WeakSet<any>();

    constructor() {
      audioCtxInstances.push(this);
    }

    createGain() {
      const node: any = new StrictFakeAudioNode("gain");
      node.gain = createStrictFakeAudioParam(1, paramStats);
      node.channelCount = 2;
      node.channelCountMode = "max";
      node.channelInterpretation = "speakers";
      this.gains.push(node);
      return node;
    }

    createBiquadFilter() {
      const node: any = new StrictFakeAudioNode("biquad");
      node.type = "lowshelf";
      node.frequency = createStrictFakeAudioParam(1000, paramStats);
      node.Q = createStrictFakeAudioParam(1, paramStats);
      node.gain = createStrictFakeAudioParam(0, paramStats);
      return node;
    }

    createDynamicsCompressor() {
      const node: any = new StrictFakeAudioNode("compressor");
      node.threshold = createStrictFakeAudioParam(-1, paramStats);
      node.knee = createStrictFakeAudioParam(6, paramStats);
      node.ratio = createStrictFakeAudioParam(12, paramStats);
      node.attack = createStrictFakeAudioParam(0.003, paramStats);
      node.release = createStrictFakeAudioParam(0.05, paramStats);
      return node;
    }

    createAnalyser() {
      const node: any = new StrictFakeAudioNode("analyser");
      node.fftSize = 256;
      node.smoothingTimeConstant = 0.72;
      node.getFloatTimeDomainData = (buf: Float32Array) => {
        buf.fill(0);
      };
      return node;
    }

    createDelay(maxDelay = 1) {
      if (!Number.isFinite(maxDelay) || maxDelay <= 0) {
        throw new Error(`Invalid maxDelayTime: ${maxDelay}`);
      }
      const node: any = new StrictFakeAudioNode("delay");
      node.maxDelayTime = maxDelay;
      node.delayTime = createStrictFakeAudioParam(0, paramStats);
      return node;
    }

    createChannelSplitter() {
      const node: any = new StrictFakeAudioNode("splitter");
      node.channelCount = 8;
      node.channelCountMode = "explicit";
      node.channelInterpretation = "discrete";
      return node;
    }

    createBuffer(channels: number, length: number, sampleRate: number) {
      if (!Number.isFinite(sampleRate) || sampleRate < 3000) {
        throw new Error(`Invalid createBuffer sampleRate: ${sampleRate}`);
      }
      return {
        numberOfChannels: channels,
        length,
        sampleRate,
        copyToChannel() {},
      };
    }

    createBufferSource() {
      const node: any = new StrictFakeAudioNode("bufferSource");
      node.buffer = null;
      node.loop = false;
      node.playbackRate = createStrictFakeAudioParam(1, paramStats);
      node.started = false;
      node.stopped = false;
      node.start = () => {
        node.started = true;
      };
      node.stop = () => {
        node.stopped = true;
      };
      this.bufferSources.push(node);
      return node;
    }

    createMediaElementSource(el: any) {
      if (this.boundElements.has(el)) {
        throw new Error(
          "InvalidStateError: HTMLMediaElement already connected previously to a MediaElementAudioSourceNode",
        );
      }
      this.boundElements.add(el);
      const node: any = new StrictFakeAudioNode("mediaSource");
      node.mediaElement = el;
      this.mediaSources.push(node);
      return node;
    }

    resume() {
      this.state = "running";
      return Promise.resolve();
    }

    close() {
      this.closed = true;
      this.state = "closed";
      return Promise.resolve();
    }
  }

  g.location = { origin: options.origin ?? "https://player.example" };
  g.AudioContext = StrictFakeAudioContext;
  g.MutationObserver = undefined;
  g.window = {
    setInterval(cb: () => void) {
      const id = nextTimerId++;
      activeIntervals.set(id, cb);
      return id;
    },
    clearInterval(id: number) {
      activeIntervals.delete(id);
    },
  };
  g.document = {
    documentElement: null,
    querySelectorAll(selector: string) {
      if (selector === "video, audio") return mediaElements.filter((el) => el.isConnected);
      return [];
    },
    addEventListener() {},
  };
  g.browser = undefined;
  g.chrome = {
    runtime: {
      id: "stress-volpitch-ext",
      onMessage: {
        addListener() {},
        removeListener() {},
      },
    },
  };

  return {
    audioCtxInstances,
    paramStats,
    activeIntervals,
    triggerAllIntervals() {
      for (const cb of Array.from(activeIntervals.values())) {
        cb();
      }
    },
    restore() {
      activeIntervals.clear();
      delete g[CONTROLLER_GLOBAL_KEY];
      g.document = saved.document;
      g.location = saved.location;
      g.window = saved.window;
      g.AudioContext = saved.AudioContext;
      g.MutationObserver = saved.MutationObserver;
      g.chrome = saved.chrome;
      g.browser = saved.browser;
    },
  };
}

// ============================================================================
// 1. CRITICAL Real-World SPA Bug: A-B Loop Stale Markers Across Video src / Duration Changes
// ============================================================================

test("Round 5 stress #1: SPA video src/currentSrc/srcObject/duration changes & primary swaps auto-clear stale A-B loops and stop abTimer", () => {
  const video1 = createStressMediaElement({
    src: "https://player.example/video-1.mp4",
    duration: 300,
    currentTime: 100,
    paused: false,
  });
  const elements: any[] = [video1];
  const env = installStressBrowserEnv(elements);

  try {
    const ctrl = new VolPitchTabController();

    // 1A. Set A=100s, B=120s on Video #1 (300s) -> active loop + abTimer running
    ctrl.handleAbAction({ kind: "set-a" });
    video1.currentTime = 120;
    const active = ctrl.handleAbAction({ kind: "set-b" });
    assert.equal(active.abLoop.enabled, true);
    assert.equal(active.abLoop.aTime, 100);
    assert.equal(active.abLoop.bTime, 120);
    assert.equal(env.activeIntervals.size, 1, "50ms abTimer must be active while A-B loop is on");

    // Simulate YouTube/Bilibili playlist auto-advance onto shorter Video #2 (45s) on the SAME <video> element!
    video1.seekHistory.length = 0;
    video1.src = "https://player.example/video-2.mp4";
    video1.currentSrc = "https://player.example/video-2.mp4";
    video1.duration = 45;
    video1.currentTime = 0;
    video1.dispatch("emptied");
    video1.dispatch("loadedmetadata");

    assert.equal(env.activeIntervals.size, 0, "abTimer must stop immediately upon SPA video src change");
    const afterShortVideo = ctrl.getStatus();
    assert.deepEqual(afterShortVideo.abLoop, createEmptyAbLoop());
    assert.equal(
      video1.seekHistory.filter((t: number) => t > 45).length,
      0,
      "Must NEVER seek past EOF on shorter Video #2",
    );

    // 1B. Same <video> swaps to a LONGER Video #3 (500s) WITHOUT dispatching `emptied` -> still clears via currentSrc mismatch!
    video1.duration = 300;
    video1.currentTime = 100;
    ctrl.handleAbAction({ kind: "set-a" });
    video1.currentTime = 120;
    ctrl.handleAbAction({ kind: "set-b" });
    assert.equal(env.activeIntervals.size, 1);

    video1.currentSrc = "https://player.example/video-3-long.mp4";
    video1.src = "https://player.example/video-3-long.mp4";
    video1.duration = 500;
    video1.currentTime = 5;
    env.triggerAllIntervals();
    assert.equal(env.activeIntervals.size, 0, "abTimer must self-stop on currentSrc change");
    assert.deepEqual(ctrl.getStatus().abLoop, createEmptyAbLoop());

    // 1C. MSE / MediaStream srcObject swap clears stale A-B loop even when src strings are empty
    const streamA = { id: "stream-a" };
    const streamB = { id: "stream-b" };
    video1.src = "";
    video1.currentSrc = "";
    video1.srcObject = streamA;
    video1.duration = 200;
    video1.currentTime = 20;
    ctrl.handleAbAction({ kind: "set-a" });
    video1.currentTime = 40;
    ctrl.handleAbAction({ kind: "set-b" });
    assert.equal(ctrl.getStatus().abLoop.enabled, true);

    video1.srcObject = streamB;
    const afterStreamSwap = ctrl.getStatus();
    assert.deepEqual(afterStreamSwap.abLoop, createEmptyAbLoop());
    assert.equal(env.activeIntervals.size, 0);

    // 1D. Duration shrink via `durationchange` below aTime + AB_MIN_GAP_SEC clears stale loop
    video1.srcObject = null;
    video1.src = "https://player.example/clip.mp4";
    video1.currentSrc = "https://player.example/clip.mp4";
    video1.duration = 300;
    video1.currentTime = 100;
    ctrl.handleAbAction({ kind: "set-a" });
    video1.currentTime = 120;
    ctrl.handleAbAction({ kind: "set-b" });
    assert.equal(ctrl.getStatus().abLoop.enabled, true);

    video1.duration = 45;
    video1.dispatch("durationchange");
    assert.deepEqual(ctrl.getStatus().abLoop, createEmptyAbLoop());
    assert.equal(env.activeIntervals.size, 0);

    // 1E. Duration shrink where bTime > duration + 0.5 (even though aTime < duration) clears stale loop
    video1.duration = 300;
    video1.currentTime = 10;
    ctrl.handleAbAction({ kind: "set-a" });
    video1.currentTime = 120;
    ctrl.handleAbAction({ kind: "set-b" });
    video1.duration = 45;
    video1.dispatch("durationchange");
    assert.deepEqual(ctrl.getStatus().abLoop, createEmptyAbLoop());
    assert.equal(env.activeIntervals.size, 0);

    // 1F. Minor VBR metadata refinement (bTime = 45.3, duration refines 45.5 -> 45.0, within 0.5s tolerance) clamps cleanly!
    video1.duration = 45.5;
    video1.currentTime = 10;
    ctrl.handleAbAction({ kind: "set-a" });
    video1.currentTime = 45.3;
    ctrl.handleAbAction({ kind: "set-b" });
    video1.duration = 45.0;
    video1.dispatch("durationchange");
    const vbrRefined = ctrl.getStatus();
    assert.equal(vbrRefined.abLoop.enabled, true);
    assert.equal(vbrRefined.abLoop.aTime, 10);
    assert.equal(vbrRefined.abLoop.bTime, 45.0);

    // 1G. Primary element replaced by a different playing unmuted video clears old A-B loop & stops abTimer
    const video2 = createStressMediaElement({
      src: "https://player.example/other.mp4",
      duration: 240,
      currentTime: 12,
      paused: false,
      muted: false,
    });
    video1.paused = true;
    elements.push(video2);
    const afterPrimarySwap = ctrl.getStatus();
    assert.deepEqual(afterPrimarySwap.abLoop, createEmptyAbLoop());
    assert.equal(env.activeIntervals.size, 0);

    // 1H. Primary element removed from DOM clears active A-B loop & stops abTimer; set-a with 0 elements is a no-op
    video2.currentTime = 10;
    ctrl.handleAbAction({ kind: "set-a" });
    video2.currentTime = 20;
    ctrl.handleAbAction({ kind: "set-b" });
    assert.equal(env.activeIntervals.size, 1);

    video1.isConnected = false;
    video2.isConnected = false;
    env.triggerAllIntervals();
    assert.equal(env.activeIntervals.size, 0, "abTimer must stop when all media elements detach");
    assert.deepEqual(ctrl.getStatus().abLoop, createEmptyAbLoop());

    const noMediaSetA = ctrl.handleAbAction({ kind: "set-a" });
    assert.deepEqual(noMediaSetA.abLoop, createEmptyAbLoop());

    ctrl.dispose();
  } finally {
    env.restore();
  }
});

// ============================================================================
// 2. 50-Cycle SPA Mount / Unmount / Reparent Torture + 10 Simultaneous Media Chaos
// ============================================================================

test("Round 5 stress #2a: 50-cycle SPA mount/unmount/reparent torture calls createMediaElementSource once and never leaks tracked nodes", () => {
  const mainVideo = createStressMediaElement({
    src: "https://player.example/reparent.mp4",
    duration: 180,
    currentTime: 15,
    paused: false,
  });
  const elements: any[] = [mainVideo];
  const env = installStressBrowserEnv(elements);

  try {
    const startMs = performance.now();
    const ctrl = new VolPitchTabController();

    const heavySettings: AudioSettings = {
      volume: 400,
      muted: false,
      semitones: 7,
      cents: 15,
      speed: 1.25,
      eq: { bass: 6, mid: -4, treble: 5 },
      mono: true,
      limiter: true,
      presetId: "custom",
    };

    const initial = ctrl.applySettings(heavySettings);
    assert.equal(initial.attachedCount, 1);
    assert.equal(initial.pitchActive, true);
    assert.equal(env.audioCtxInstances.length, 1);
    const ctx = env.audioCtxInstances[0];
    const masterInput = ctx.gains[0];
    const listenerBaseline = mainVideo._listeners.length;

    for (let cycle = 0; cycle < 50; cycle++) {
      // Detach from DOM
      mainVideo.isConnected = false;
      const detachedStatus = ctrl.getStatus();
      assert.equal(detachedStatus.mediaCount, 0, `Cycle ${cycle}: detached mediaCount must be 0`);
      assert.equal(detachedStatus.attachedCount, 0, `Cycle ${cycle}: detached attachedCount must be 0`);
      assert.equal(
        ctx.mediaSources[0].connections.has(masterInput),
        false,
        `Cycle ${cycle}: detached source must disconnect from masterInput`,
      );

      // Re-attach to a new parent container (alternate status scan vs play event trigger)
      mainVideo.isConnected = true;
      if (cycle % 2 === 0) {
        mainVideo.dispatch("play");
      }
      const reattachedStatus = ctrl.getStatus();
      assert.equal(reattachedStatus.mediaCount, 1, `Cycle ${cycle}: reattached mediaCount must be 1`);
      assert.equal(reattachedStatus.attachedCount, 1, `Cycle ${cycle}: reattached attachedCount must be 1`);
      assert.equal(reattachedStatus.corsDegraded, false, `Cycle ${cycle}: must not flag corsDegraded`);
      assert.equal(
        ctx.mediaSources[0].connections.has(masterInput),
        true,
        `Cycle ${cycle}: reattached source must reconnect to masterInput`,
      );
      assert.equal(
        ctx.mediaSources.length,
        1,
        `Cycle ${cycle}: createMediaElementSource must be called EXACTLY ONCE`,
      );
      assert.equal(
        mainVideo._listeners.length,
        listenerBaseline,
        `Cycle ${cycle}: element listeners must never duplicate`,
      );
    }

    // Mount and permanently discard 30 ephemeral SPA feed videos -> trackedElements must not leak!
    for (let i = 0; i < 30; i++) {
      const ephemeral = createStressMediaElement({
        src: `https://player.example/feed-${i}.mp4`,
        muted: true,
        paused: false,
      });
      elements.push(ephemeral);
      ctrl.getStatus();
      ephemeral.isConnected = false;
    }
    const afterPrune = ctrl.getStatus();
    assert.equal(afterPrune.mediaCount, 1, "Detached ephemeral SPA nodes must never leak in trackedElements");
    assert.equal(afterPrune.attachedCount, 1);
    assert.equal(env.paramStats.directWrites, 0);
    assert.equal(env.paramStats.nonFiniteArgs, 0);

    const elapsedMs = performance.now() - startMs;
    console.log(`[Round 5 Benchmark] 50-cycle SPA reparent + 30 ephemeral prune: ${elapsedMs.toFixed(1)} ms`);

    ctrl.dispose();
  } finally {
    env.restore();
  }
});

test("Round 5 stress #2b: 10 simultaneous media chaos dynamically selects active unmuted player and tracks A-B loop accurately", () => {
  // 8 muted autoplay background feed videos + 1 paused unmuted audio + 1 playing unmuted main video
  const elements: any[] = [];
  for (let i = 0; i < 8; i++) {
    elements.push(
      createStressMediaElement({
        src: `https://player.example/feed-${i}.mp4`,
        paused: false,
        muted: true,
        volume: 1.0,
        duration: 20 + i * 10,
        currentTime: 5 + i,
      }),
    );
  }
  const pausedAudio = createStressMediaElement({
    src: "https://player.example/podcast.mp3",
    paused: true,
    muted: false,
    volume: 1.0,
    duration: 1800,
    currentTime: 90,
  });
  const mainVideo = createStressMediaElement({
    src: "https://player.example/main-lesson.mp4",
    paused: false,
    muted: false,
    volume: 0.85,
    duration: 240,
    currentTime: 30,
  });
  elements.push(pausedAudio, mainVideo);

  const env = installStressBrowserEnv(elements);

  try {
    const ctrl = new VolPitchTabController();

    const s0 = ctrl.getStatus();
    assert.equal(s0.mediaCount, 10);
    assert.equal(s0.duration, 240, "Primary selector must pick playing unmuted mainVideo (#9)");
    assert.equal(s0.currentTime, 30);

    // Set A=30, B=40 on mainVideo and confirm tick wraps mainVideo (NOT any muted background video!)
    ctrl.handleAbAction({ kind: "set-a" });
    // Regression caught by live Chromium CDP stress: while mainVideo seeks/rebuffers (readyState drops
    // transiently from 4 -> 1), muted autoplay background videos (readyState=4) must NEVER steal primary
    // focus or clear the user's A-B loop!
    mainVideo.readyState = 1;
    assert.equal(
      ctrl.getStatus().duration,
      240,
      "Seeking/buffering unmuted mainVideo (readyState=1) must beat muted background videos (readyState=4)",
    );
    assert.equal(
      ctrl.getStatus().abLoop.aTime,
      30,
      "Transient seek/rebuffer readyState=1 must NEVER clear user's A-B marker",
    );
    mainVideo.readyState = 4;

    mainVideo.currentTime = 40;
    ctrl.handleAbAction({ kind: "set-b" });
    mainVideo.currentTime = 40.2;
    env.triggerAllIntervals();
    assert.equal(mainVideo.currentTime, 30, "A-B loop must seek active unmuted mainVideo back to A");
    assert.equal(ctrl.getStatus().abLoop.loopCount, 1);

    // Dynamically switch active unmuted playback across 4 different elements (indices 3, 7, 8, 0)
    const switchOrder = [3, 7, 8, 0];
    let currentPrimary = mainVideo;
    for (const nextIdx of switchOrder) {
      currentPrimary.paused = true;
      currentPrimary.muted = true;

      const nextEl = elements[nextIdx]!;
      nextEl.paused = false;
      nextEl.muted = false;
      nextEl.volume = 0.9;
      nextEl.currentTime = 12;

      const st = ctrl.getStatus();
      assert.equal(
        st.duration,
        nextEl.duration,
        `Primary must dynamically follow active unmuted element #${nextIdx}`,
      );
      assert.deepEqual(
        st.abLoop,
        createEmptyAbLoop(),
        "Switching primary media element must auto-clear previous player's A-B loop",
      );

      // Verify selectPrimaryMediaIndex pure function agrees 100%
      const expectedIdx = selectPrimaryMediaIndex(
        elements.map((el) => ({
          paused: el.paused,
          ended: el.ended,
          muted: el.muted,
          volume: el.volume,
          readyState: el.readyState,
          duration: el.duration,
        })),
      );
      assert.equal(expectedIdx, nextIdx);

      // Set fresh A-B loop on the newly active element and verify it wraps accurately
      ctrl.handleAbAction({ kind: "set-a" });
      nextEl.currentTime = 15;
      ctrl.handleAbAction({ kind: "set-b" });
      nextEl.currentTime = 15.1;
      env.triggerAllIntervals();
      assert.equal(nextEl.currentTime, 12);
      assert.equal(ctrl.getStatus().abLoop.loopCount, 1);

      currentPrimary = nextEl;
    }

    ctrl.dispose();
  } finally {
    env.restore();
  }
});

// ============================================================================
// 3. 200-Step DSP & Pitch-Shifter Fuzz + Multi-Sample-Rate Torture
// ============================================================================

test("Round 5 stress #3: 200-step DSP/pitch-shifter fuzz across all 6 standard sample rates (8–192 kHz) & 10,000-phase Hann unity", () => {
  const startMs = performance.now();

  // 3A. 10,000-phase Hann unity invariant (1.0 +/- 1e-12)
  let maxHannErr = 0;
  for (let i = 0; i < 10_000; i++) {
    const phi = i / 10_000;
    const err = Math.abs(hann4PhaseSum(phi) - 1.0);
    if (err > maxHannErr) maxHannErr = err;
    assert.ok(err < 1e-12, `Hann 4-phase sum drifted at phi=${phi}: err=${err}`);
  }

  // 3B. Multi-sample-rate exact equal-temperament pitch invariant (zero playbackRate clamp detuning!)
  const sampleRates = [8000, 22050, 44100, 48000, 96000, 192000];
  const pitchGrid: Array<[number, number]> = [
    [-12, -50],
    [-12, 0],
    [-7, -25],
    [-1, -50],
    [0, -32],
    [0, 0],
    [0, 32],
    [1, 50],
    [7, 25],
    [12, 0],
    [12, 50],
  ];

  for (const sr of sampleRates) {
    const bufferDurationSec = PITCH_BUFFER_LENGTH / sr;
    for (const [s, c] of pitchGrid) {
      const p = computePitchModulation(s, c, sr, PITCH_BUFFER_LENGTH, PITCH_WINDOW_SEC, PITCH_BASE_DELAY_SEC);
      const expectedRatio = s === 0 && c === 0 ? 1.0 : Math.pow(2, (s + c / 100) / 12);
      assert.ok(
        Math.abs(p.ratio - expectedRatio) < 1e-12,
        `Ratio mismatch at ${sr}Hz (${s}st/${c}c): got ${p.ratio}, want ${expectedRatio}`,
      );
      if (!p.bypass) {
        const expectedRate = p.modFrequencyHz * bufferDurationSec;
        assert.ok(
          Math.abs(p.playbackRate - expectedRate) < 1e-12,
          `PlaybackRate clamped/detuned at ${sr}Hz (${s}st/${c}c): got ${p.playbackRate}, want ${expectedRate}`,
        );
      }
    }
    // Also verify even minimum safe window (0.02s) at 8 kHz & +12st/+50c never hits clamp!
    const extreme = computePitchModulation(12, 50, sr, PITCH_BUFFER_LENGTH, 0.02, PITCH_BASE_DELAY_SEC);
    assert.ok(
      Math.abs(extreme.playbackRate - extreme.modFrequencyHz * bufferDurationSec) < 1e-12,
      `Extreme 20ms window detuned at ${sr}Hz`,
    );
  }

  // Verify non-finite windowSec / baseDelaySec fall back to documented defaults
  const nanWin = computePitchModulation(4, 0, 48_000, PITCH_BUFFER_LENGTH, Number.NaN, Number.NaN);
  assert.equal(nanWin.baseDelaySec, PITCH_BASE_DELAY_SEC + PITCH_WINDOW_SEC);
  assert.equal(nanWin.rampScaleSec, -PITCH_WINDOW_SEC);

  // Verify smoothAudioParam guards non-finite param.value fallback safely
  const fallbackEvents: number[] = [];
  smoothAudioParam(
    {
      value: Number.NaN,
      setValueAtTime(v: number) {
        fallbackEvents.push(v);
      },
      setTargetAtTime(v: number) {
        fallbackEvents.push(v);
      },
      cancelScheduledValues() {},
    },
    2.5,
    1.0,
  );
  assert.deepEqual(fallbackEvents, [2.5, 2.5]);

  // 3C. 200-step randomized + adversarial boundary fuzz across EVERY sample rate (6 x 200 = 1,200 steps)
  const volPool = [0, 100, 600, -50, 999, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY];
  const semiPool = [-12, -7, -1, 0, 1, 7, 12, -99, 99, Number.NaN, Number.POSITIVE_INFINITY];
  const centPool = [-50, -32, 0, 32, 50, -200, 200, Number.NaN, Number.NEGATIVE_INFINITY];
  const speedPool = [0.25, 0.5, 1.0, 1.5, 4.0, 0, -3, 99, Number.NaN, Number.POSITIVE_INFINITY];
  const eqPool = [-12, -6, 0, 6, 12, -50, 50, Number.NaN, Number.POSITIVE_INFINITY];

  let totalScheduledCalls = 0;

  for (const sr of sampleRates) {
    const rng = createMulberry32(0x5f3759df ^ sr);
    const video = createStressMediaElement({
      src: "https://player.example/fuzz.mp4",
      duration: 200,
      paused: false,
    });
    const env = installStressBrowserEnv([video], { sampleRate: sr });

    try {
      const ctrl = new VolPitchTabController();
      const FakeCtx = (globalThis as Record<string, any>).AudioContext;
      const standaloneCtx = new FakeCtx();
      const standaloneShifter = new FourPhasePitchShifter(standaloneCtx);

      let prevSemi = 0;
      let prevCent = 0;

      for (let step = 0; step < 200; step++) {
        // Every 25th step exercises full resetAll()
        if (step > 0 && step % 25 === 0) {
          const resetSt = ctrl.resetAll();
          assert.equal(resetSt.pitchActive, false);
          assert.equal(video.playbackRate, 1.0);
          standaloneShifter.setPitch(0, 0);
          prevSemi = 0;
          prevCent = 0;
          continue;
        }

        const pick = <T,>(arr: T[]): T => arr[Math.floor(rng() * arr.length)]!;
        const useAdversarial = rng() < 0.55;

        const semitones = useAdversarial ? pick(semiPool) : Math.round((rng() * 2 - 1) * 15);
        const cents = useAdversarial ? pick(centPool) : Math.round((rng() * 2 - 1) * 65);
        const volume = useAdversarial ? pick(volPool) : rng() * 650 - 25;
        const speed = useAdversarial ? pick(speedPool) : rng() * 4.5;
        const eq = {
          bass: useAdversarial ? pick(eqPool) : rng() * 28 - 14,
          mid: useAdversarial ? pick(eqPool) : rng() * 28 - 14,
          treble: useAdversarial ? pick(eqPool) : rng() * 28 - 14,
        };
        const mono = rng() < 0.5;
        const limiter = rng() < 0.7;
        const muted = rng() < 0.2;

        // Check transition delay bounds from previous pitch -> new pitch
        const bounds = evaluatePitchTransitionDelayBounds(prevSemi, prevCent, semitones, cents, 24);
        assert.ok(
          bounds.minDelaySec >= PITCH_BASE_DELAY_SEC - 1e-12 &&
            bounds.maxDelaySec <= PITCH_MAX_DELAY_SEC,
          `Out-of-bounds delay transition (${prevSemi}st/${prevCent}c -> ${semitones}st/${cents}c): ${JSON.stringify(bounds)}`,
        );

        const raw: AudioSettings = {
          volume,
          muted,
          semitones,
          cents,
          speed,
          eq,
          mono,
          limiter,
          presetId: "custom",
        };
        const status = ctrl.applySettings(raw);
        standaloneShifter.setPitch(semitones, cents);

        assert.equal(Number.isFinite(video.playbackRate), true);
        assert.ok(video.playbackRate >= 0.25 && video.playbackRate <= 4.0);
        assert.equal(standaloneShifter.currentSemitones, clampSemitones(semitones));
        assert.equal(standaloneShifter.currentCents, clampCents(cents));
        assert.equal(status.pitchActive, clampSemitones(semitones) !== 0 || clampCents(cents) !== 0);

        prevSemi = clampSemitones(semitones);
        prevCent = clampCents(cents);
      }

      assert.equal(env.paramStats.directWrites, 0, `Direct AudioParam .value writes at ${sr}Hz`);
      assert.equal(env.paramStats.nonFiniteArgs, 0, `Non-finite AudioParam scheduled at ${sr}Hz`);
      assert.ok(env.paramStats.scheduledCalls > 1000);
      totalScheduledCalls += env.paramStats.scheduledCalls;

      standaloneShifter.dispose();
      ctrl.dispose();
    } finally {
      env.restore();
    }
  }

  // Also explicitly verify +12st/+50c <-> -12st/-50c sign flip bounds
  for (const [s1, c1, s2, c2] of [
    [12, 50, -12, -50],
    [-12, -50, 12, 50],
  ] as const) {
    const b = evaluatePitchTransitionDelayBounds(s1, c1, s2, c2, 100);
    assert.ok(b.minDelaySec >= PITCH_BASE_DELAY_SEC - 1e-12);
    assert.ok(b.maxDelaySec <= PITCH_MAX_DELAY_SEC);
  }

  const elapsedMs = performance.now() - startMs;
  console.log(
    `[Round 5 Benchmark] 1,200-step multi-SR DSP fuzz (${totalScheduledCalls} AudioParam calls, maxHannErr=${maxHannErr.toExponential(2)}): ${elapsedMs.toFixed(1)} ms`,
  );
});

// ============================================================================
// 4. A-B Loop Extreme Boundary Torture
// ============================================================================

test("Round 5 stress #4: A-B loop extreme boundary torture (ultra-short clips, live/VOD transitions, 50x rapid nudges, auto-swap, malformed actions)", () => {
  // 4A. Ultra-short clips (< AB_MIN_GAP_SEC = 0.25s) cleanly refuse invalid loops
  for (const shortDur of [0.05, 0.2]) {
    let st = createEmptyAbLoop();
    for (const act of [
      { kind: "set-a" as const },
      { kind: "set-b" as const },
      { kind: "toggle" as const },
      { kind: "tick" as const, ended: true },
    ]) {
      const res = reduceAbLoop(st, act, shortDur * 0.5, shortDur);
      st = res.state;
      assert.deepEqual(st, createEmptyAbLoop(), `Ultra-short ${shortDur}s clip must never enable sub-gap loop`);
      assert.equal(res.seekTo, null);
    }
  }

  // 4B. Just-valid 0.30s clip supports tight A-B loop & clamping near EOF
  let tight = createEmptyAbLoop();
  tight = reduceAbLoop(tight, { kind: "set-a" }, 0.29, 0.3).state;
  assert.equal(tight.aTime, 0.05, "set-a near EOF must clamp to duration - AB_MIN_GAP_SEC");
  const tightB = reduceAbLoop(tight, { kind: "set-b" }, 0.3, 0.3);
  assert.equal(tightB.state.aTime, 0.05);
  assert.equal(tightB.state.bTime, 0.3);
  assert.equal(tightB.state.enabled, true);
  assert.equal(tightB.seekTo, 0.05);

  // 4C. duration = 0, NaN, and Live (Infinity) -> VOD -> Live -> VOD transitions
  for (const unknownDur of [0, Number.NaN, -5]) {
    const rA = reduceAbLoop(createEmptyAbLoop(), { kind: "set-a" }, 12, unknownDur);
    assert.equal(rA.state.aTime, 12);
    const rB = reduceAbLoop(rA.state, { kind: "set-b" }, 24, unknownDur);
    assert.equal(rB.state.enabled, true);
    assert.equal(rB.state.aTime, 12);
    assert.equal(rB.state.bTime, 24);
  }

  let liveVod = createEmptyAbLoop();
  // Live stream -> blocked
  liveVod = reduceAbLoop(liveVod, { kind: "set-a" }, 500, Number.POSITIVE_INFINITY).state;
  assert.deepEqual(liveVod, createEmptyAbLoop());
  // Switches to VOD 120s -> works
  liveVod = reduceAbLoop(liveVod, { kind: "set-a" }, 15, 120).state;
  liveVod = reduceAbLoop(liveVod, { kind: "set-b" }, 35, 120).state;
  assert.equal(liveVod.enabled, true);
  // Switches back to Live stream -> auto-clears!
  const backToLive = reduceAbLoop(liveVod, { kind: "tick" }, 20, Number.POSITIVE_INFINITY);
  assert.deepEqual(backToLive.state, createEmptyAbLoop());
  assert.equal(backToLive.seekTo, null);

  // 4D. 50x rapid randomized nudges (±0.5s, ±10s, ±999s, NaN, Infinity) never invert or escape [0, duration]
  const rng = createMulberry32(0x1337c0de);
  const dur = 12.0;
  let nudged: AbLoopState = { aTime: 3.0, bTime: 6.0, enabled: true, loopCount: 0 };
  const deltas = [-10, -0.5, 0.5, 10, -999, 999, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY];
  for (let i = 0; i < 50; i++) {
    const kind = i % 2 === 0 ? ("nudge-a" as const) : ("nudge-b" as const);
    const deltaSec = deltas[Math.floor(rng() * deltas.length)]!;
    const before = { ...nudged };
    const res = reduceAbLoop(nudged, { kind, deltaSec }, 4.5, dur);
    nudged = res.state;
    assert.ok(nudged.aTime !== null && nudged.bTime !== null);
    assert.ok(nudged.aTime >= 0 && nudged.aTime <= dur);
    assert.ok(nudged.bTime >= 0 && nudged.bTime <= dur);
    assert.ok(nudged.bTime - nudged.aTime >= AB_MIN_GAP_SEC - 1e-6);
    if (!Number.isFinite(deltaSec)) {
      assert.deepEqual(nudged, before, `Non-finite deltaSec=${deltaSec} must behave as 0 (not jump by -10s!)`);
    }
  }

  // 4E. Repeated set-b earlier than aTime (auto-swap)
  let swapSt: AbLoopState = { aTime: 40, bTime: null, enabled: false, loopCount: 0 };
  for (const earlierCur of [25, 10, 2, 0.05, 0]) {
    const sw = reduceAbLoop(swapSt, { kind: "set-b" }, earlierCur, 60);
    swapSt = sw.state;
    assert.equal(swapSt.enabled, true);
    assert.ok(swapSt.aTime !== null && swapSt.bTime !== null);
    assert.ok(swapSt.aTime >= 0 && swapSt.bTime <= 60);
    assert.ok(swapSt.bTime - swapSt.aTime >= AB_MIN_GAP_SEC - 1e-6);
    assert.equal(sw.seekTo, swapSt.aTime);
  }

  // 4F. tick with ended: true wraps back to A; stale duration on tick clears cleanly
  const endedTick = reduceAbLoop(
    { aTime: 5, bTime: 10, enabled: true, loopCount: 2 },
    { kind: "tick", ended: true },
    8.5,
    10,
  );
  assert.equal(endedTick.seekTo, 5);
  assert.equal(endedTick.state.loopCount, 3);

  const staleTick = reduceAbLoop(
    { aTime: 100, bTime: 120, enabled: true, loopCount: 2 },
    { kind: "tick", ended: true },
    45,
    45,
  );
  assert.deepEqual(staleTick.state, createEmptyAbLoop());
  assert.equal(staleTick.seekTo, null);

  // 4G. Malformed sanitizeAbLoopAction & sanitizeAbLoopState + reconcileAbLoopForDuration
  for (const bad of [null, undefined, 42, "set-a", [], {}, { kind: "evil" }, { kind: 123 }]) {
    assert.equal(sanitizeAbLoopAction(bad), null);
  }
  assert.deepEqual(sanitizeAbLoopAction({ kind: "nudge-a", deltaSec: Number.NaN }), {
    kind: "nudge-a",
    deltaSec: 0,
  });
  assert.deepEqual(sanitizeAbLoopAction({ kind: "nudge-b", deltaSec: Number.POSITIVE_INFINITY }), {
    kind: "nudge-b",
    deltaSec: 0,
  });
  assert.deepEqual(sanitizeAbLoopAction({ kind: "nudge-a", deltaSec: Number.NEGATIVE_INFINITY }), {
    kind: "nudge-a",
    deltaSec: 0,
  });
  assert.deepEqual(sanitizeAbLoopAction({ kind: "nudge-b", deltaSec: "5" }), {
    kind: "nudge-b",
    deltaSec: 0,
  });
  assert.deepEqual(sanitizeAbLoopAction({ kind: "nudge-a", deltaSec: -999 }), {
    kind: "nudge-a",
    deltaSec: -10,
  });

  assert.deepEqual(sanitizeAbLoopState(null), createEmptyAbLoop());
  assert.deepEqual(sanitizeAbLoopState("bad"), createEmptyAbLoop());
  assert.deepEqual(
    sanitizeAbLoopState({ aTime: 50, bTime: 10, enabled: true, loopCount: 9 }),
    createEmptyAbLoop(),
  );
  assert.deepEqual(
    sanitizeAbLoopState({ aTime: Number.NaN, bTime: Number.POSITIVE_INFINITY, enabled: true }),
    createEmptyAbLoop(),
  );

  const recClear = reconcileAbLoopForDuration({ aTime: 100, bTime: 120, enabled: true, loopCount: 4 }, 45);
  assert.equal(recClear.changed, true);
  assert.deepEqual(recClear.state, createEmptyAbLoop());
});

// ============================================================================
// 5. Concurrent 30-Tab Background & Corrupted Storage Stress
// ============================================================================

test("Round 5 stress #5: 30 concurrent tabs, cooldown-guarded poll recovery, 60+ site profiles & corrupted/prototype-pollution storage", async () => {
  const startMs = performance.now();

  // 5A. 30 concurrent tabs firing interleaved mutations, reloads (within & beyond 1500ms cooldown), and removals
  const queue = createKeyedSerialQueue<number>();
  const tabVolumes = new Map<number, number>();
  const tabAlive = new Map<number, boolean>();
  const tabInjectFail = new Map<number, boolean>();
  const injectCounts = new Map<number, number>();
  let clockMs = 50_000;

  for (let id = 1; id <= 30; id++) {
    tabVolumes.set(id, 100);
    tabAlive.set(id, id % 3 !== 0); // 10 tabs start "reloaded" (dead controller)
    tabInjectFail.set(id, id % 5 === 0); // 6 tabs fail initial reload recovery to verify cooldown
    injectCounts.set(id, 0);
  }

  const recoverer = createPollStatusRecoverer({
    sendGetStatus: async (tabId) =>
      tabAlive.get(tabId)
        ? {
            ok: true,
            data: {
              mediaCount: 1,
              attachedCount: 1,
              corsDegradedCount: 0,
              corsDegraded: false,
              playing: true,
              isLiveStream: false,
              currentTime: 5,
              duration: 120,
              audioContextState: "running",
              pitchActive: false,
              abLoop: createEmptyAbLoop(),
              meter: { rms: 0.2, peak: 0.3, db: -14, clipping: false, active: true },
            },
          }
        : null,
    getTab: async (tabId) => ({ id: tabId, url: `https://tab${tabId}.example.com/watch` }),
    hasHostAccess: async () => true,
    ensureInjected: async (tabId) => {
      injectCounts.set(tabId, (injectCounts.get(tabId) ?? 0) + 1);
      await new Promise((r) => setTimeout(r, (tabId % 4) + 1));
      if (tabInjectFail.get(tabId)) return false;
      tabAlive.set(tabId, true);
      return true;
    },
    getStoredEntry: async (tabId) => ({
      settings: { ...cloneDefaultSettings(), volume: tabVolumes.get(tabId) ?? 100 },
      abLoop: createEmptyAbLoop(),
      hostname: `tab${tabId}.example.com`,
      updatedAt: clockMs,
    }),
    getProfile: async () => null,
    applySettings: async (tabId, settings) => ({
      settings,
      status: {
        mediaCount: 1,
        attachedCount: 1,
        corsDegradedCount: 0,
        corsDegraded: false,
        playing: true,
        isLiveStream: false,
        currentTime: 5,
        duration: 120,
        audioContextState: "running",
        pitchActive: false,
        abLoop: createEmptyAbLoop(),
        meter: { rms: 0.2, peak: 0.3, db: -14, clipping: false, active: true },
      },
    }),
    clearStaleSession: async () => {},
    enqueueTab: (tabId, task) => queue.enqueue(tabId, task),
    now: () => clockMs,
  });

  // Fire 5 serialized volume bumps (+25 each) + 2 polls concurrently across all 30 tabs!
  const allOps: Array<Promise<unknown>> = [];
  for (let id = 1; id <= 30; id++) {
    for (let step = 0; step < 5; step++) {
      allOps.push(
        queue.enqueue(id, async () => {
          const cur = tabVolumes.get(id) ?? 100;
          await new Promise((r) => setTimeout(r, (id + step) % 3));
          tabVolumes.set(id, cur + 25);
        }),
      );
    }
    allOps.push(recoverer.pollStatus(id));
    allOps.push(recoverer.pollStatus(id));
  }
  await Promise.all(allOps);

  // Every single one of the 30 tabs MUST have exact 100 + 5*25 = 225 (zero lost updates!)
  for (let id = 1; id <= 30; id++) {
    assert.equal(tabVolumes.get(id), 225, `Lost concurrent mutation on tab ${id}`);
  }

  // Tabs that failed injection (id % 3 === 0 && id % 5 === 0 -> tab 15, 30) MUST throttle within 1500ms cooldown
  for (const failedTab of [15, 30]) {
    assert.equal(injectCounts.get(failedTab), 1, `Tab ${failedTab} must not spin-loop on concurrent poll`);
    clockMs += 400;
    await recoverer.pollStatus(failedTab);
    assert.equal(injectCounts.get(failedTab), 1, `Tab ${failedTab} must stay throttled inside cooldown`);
  }

  // Advance past 1500ms cooldown and let injection succeed -> must recover cleanly!
  clockMs += POLL_RECOVER_COOLDOWN_MS + 10;
  for (const failedTab of [15, 30]) {
    tabInjectFail.set(failedTab, false);
    const recovered = await recoverer.pollStatus(failedTab);
    assert.equal(injectCounts.get(failedTab), 2);
    assert.equal(recovered.mediaCount, 1);
  }

  // Simulate closing all 30 tabs -> queue & recoverer leak ZERO entries
  for (let id = 1; id <= 30; id++) {
    recoverer.clearTab(id);
  }
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(queue.activeKeyCount, 0, "KeyedSerialQueue must prune all 30 drained tab keys");

  // 5B. 60 concurrent remembered hostnames + 300-site quota/LRU cap + corrupted storage torture
  const g = globalThis as Record<string, any>;
  const savedBrowser = g.browser;
  const savedChrome = g.chrome;
  const fakeStore: Record<string, any> = {};

  g.browser = undefined;
  g.chrome = {
    storage: {
      local: {
        async get(key: string) {
          await new Promise((r) => setTimeout(r, 1));
          return { [key]: fakeStore[key] };
        },
        async set(obj: Record<string, unknown>) {
          await new Promise((r) => setTimeout(r, 1));
          Object.assign(fakeStore, obj);
        },
      },
    },
  };

  try {
    // 60 concurrent saveSiteProfile writes serialized cleanly via siteProfileWriteQueue
    await Promise.all(
      Array.from({ length: 60 }, (_, idx) =>
        saveSiteProfile(`site-${idx}.example.org`, {
          ...cloneDefaultSettings(),
          volume: 110 + idx * 5,
          semitones: (idx % 12) - 6,
        }),
      ),
    );
    const loaded60 = await loadAllSiteProfiles();
    assert.equal(Object.keys(loaded60).length, 60, "All 60 concurrent site profile saves must persist without lost writes");
    assert.equal(loaded60["site-59.example.org"]?.settings.volume, 110 + 59 * 5);

    // Remove 10 concurrently
    await Promise.all(
      Array.from({ length: 10 }, (_, idx) => removeSiteProfile(`site-${idx}.example.org`)),
    );
    const loaded50 = await loadAllSiteProfiles();
    assert.equal(Object.keys(loaded50).length, 50);

    // Prototype pollution & adversarial corrupted storage.local entries
    const hugeString = "a".repeat(20_000);
    const corruptRaw = JSON.parse(
      JSON.stringify({
        __proto__: { settings: { volume: 600 }, updatedAt: 9999 },
        constructor: { settings: { volume: 550 }, updatedAt: 9999 },
        prototype: { settings: { volume: 500 }, updatedAt: 9999 },
        CONSTRUCTOR: { settings: { volume: 450 }, updatedAt: 9999 },
        "YouTube.com": { settings: { volume: 180 }, updatedAt: 100 },
        "youtube.com": { settings: { volume: 320 }, updatedAt: 500 },
        "null-val.example": null,
        "array-val.example": [1, 2, 3],
        "string-val.example": hugeString,
        [hugeString]: { settings: { volume: 200 }, updatedAt: 10 },
        "bad-settings.example": {
          settings: {
            volume: "NaN",
            semitones: 9999,
            cents: null,
            speed: "fast",
            eq: "broken",
            mono: 123,
            limiter: "no",
            presetId: hugeString,
          },
          updatedAt: "not-a-number",
        },
      }),
    );
    // Explicitly define an own "__proto__" property (as JSON.parse does!)
    Object.defineProperty(corruptRaw, "__proto__", {
      value: { settings: { volume: 600 }, updatedAt: 9999 },
      enumerable: true,
      configurable: true,
    });

    fakeStore[SITE_PROFILES_STORAGE_KEY] = corruptRaw;
    const sanitizedProfiles = await loadAllSiteProfiles();
    assert.equal(Object.getPrototypeOf(sanitizedProfiles), null);
    assert.equal(({} as Record<string, unknown>).volume, undefined, "Object.prototype must NEVER be polluted");
    assert.equal(Object.prototype.hasOwnProperty.call(sanitizedProfiles, "__proto__"), false);
    assert.equal(Object.prototype.hasOwnProperty.call(sanitizedProfiles, "constructor"), false);
    assert.equal(Object.prototype.hasOwnProperty.call(sanitizedProfiles, "prototype"), false);
    assert.equal(
      sanitizedProfiles["youtube.com"]?.settings.volume,
      320,
      "Case-insensitive duplicate hostname must preserve NEWER updatedAt entry (320, not older 180!)",
    );
    assert.equal(sanitizedProfiles["null-val.example"], undefined);
    assert.equal(sanitizedProfiles["array-val.example"], undefined);
    assert.equal(sanitizedProfiles["string-val.example"], undefined);
    assert.equal(sanitizedProfiles["bad-settings.example"]?.settings.volume, 100);
    assert.equal(sanitizedProfiles["bad-settings.example"]?.settings.semitones, 12);
    assert.equal(sanitizedProfiles["bad-settings.example"]?.settings.presetId, "custom");

    // Non-object corrupted storage payloads (null, array, primitive) never throw
    for (const badPayload of [null, undefined, 123, "corrupt", [1, 2, 3]]) {
      fakeStore[SITE_PROFILES_STORAGE_KEY] = badPayload;
      assert.equal(Object.keys(await loadAllSiteProfiles()).length, 0);
      fakeStore[UI_PREFS_STORAGE_KEY] = badPayload;
      const prefs = await loadUiPreferences("en");
      assert.deepEqual(prefs, {
        language: "en",
        theme: "auto",
        eqExpanded: false,
        abExpanded: false,
      });
    }

    // Over-quota protection: 320 unique sites strictly capped at MAX_SAVED_SITES (250) & JSON size < 100 KB
    const overQuota: Record<string, SiteProfile> = {};
    for (let i = 0; i < 320; i++) {
      const host = `quota-${i}.example.com`;
      overQuota[host] = {
        hostname: host,
        settings: sanitizeAudioSettings({ volume: 150, semitones: 2 }),
        updatedAt: i + 1,
      };
    }
    const serialized = serializeSiteProfilesMap(overQuota);
    assert.equal(Object.keys(serialized).length, MAX_SAVED_SITES);
    assert.ok("quota-319.example.com" in serialized);
    assert.ok(!("quota-0.example.com" in serialized));
    const serializedBytes = Buffer.byteLength(JSON.stringify(serialized), "utf8");
    assert.ok(
      serializedBytes < 120_000,
      `250-site profile storage payload (${serializedBytes} B) must stay safely under storage.local quota`,
    );

    // Corrupted storage.session map sanitization (prototype pollution, bad tabIds, bad abLoop)
    const rawSession: Record<string, unknown> = {
      "12": {
        settings: { volume: 280, semitones: 3 },
        abLoop: "corrupted-string",
        hostname: "HTTPS://WWW.BILIBILI.COM/video/1",
        updatedAt: 1000,
      },
      "13": {
        settings: { volume: 200 },
        abLoop: { aTime: 50, bTime: 10, enabled: true, loopCount: -5 },
        hostname: 99999,
        updatedAt: Number.NaN,
      },
      "-1": { settings: { volume: 300 } },
      "not-a-tab": { settings: { volume: 300 } },
      constructor: { settings: { volume: 600 } },
      prototype: { settings: { volume: 600 } },
      "14": null,
      "15": [1, 2, 3],
    };
    Object.defineProperty(rawSession, "__proto__", {
      value: { settings: { volume: 600 } },
      enumerable: true,
      configurable: true,
    });
    const cleanSession = parseTabSessionMap(rawSession);
    assert.deepEqual(Object.keys(cleanSession).sort(), ["12", "13"]);
    assert.equal(cleanSession["12"]?.hostname, "www.bilibili.com");
    assert.deepEqual(cleanSession["12"]?.abLoop, createEmptyAbLoop());
    assert.equal(cleanSession["13"]?.hostname, null);
    assert.deepEqual(cleanSession["13"]?.abLoop, createEmptyAbLoop());
    assert.equal(normalizeHostname("constructor"), null);
    assert.equal(normalizeHostname("prototype"), null);
    assert.equal(normalizeHostname("__proto__"), null);

    // Also test parseSiteProfilesMap with >MAX_SAVED_SITES duplicate case-insensitive entries
    const dupMap: Record<string, any> = {};
    for (let i = 0; i < MAX_SAVED_SITES; i++) {
      dupMap[`Site-${i}.example.com`] = { settings: { volume: 120 }, updatedAt: 10 };
      dupMap[`site-${i}.example.com`] = { settings: { volume: 240 }, updatedAt: 50 };
    }
    const parsedDup = parseSiteProfilesMap(dupMap);
    assert.equal(Object.keys(parsedDup).length, MAX_SAVED_SITES);
    assert.equal(parsedDup["site-0.example.com"]?.settings.volume, 240);

    const elapsedMs = performance.now() - startMs;
    console.log(
      `[Round 5 Benchmark] 30-tab concurrency + 60 site saves + 320-site LRU (${serializedBytes}B) + corruption defense: ${elapsedMs.toFixed(1)} ms`,
    );
  } finally {
    g.browser = savedBrowser;
    g.chrome = savedChrome;
  }
});

// ============================================================================
// 6. Live Headless Chromium CDP Stress Test under Strict CSP
// ============================================================================

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function findLocalChromiumBinaries(): string[] {
  const candidates: Array<string | undefined> = [process.env.CHROME_BIN];
  const localAppData = process.env.LOCALAPPDATA;
  if (localAppData) {
    const pwRoot = path.join(localAppData, "ms-playwright");
    if (fs.existsSync(pwRoot)) {
      const dirs = fs
        .readdirSync(pwRoot)
        .filter((d) => /^chromium-\d+$/.test(d))
        .sort()
        .reverse();
      for (const d of dirs) {
        candidates.push(path.join(pwRoot, d, "chrome-win64", "chrome.exe"));
      }
    }
  }
  candidates.push(
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/usr/bin/microsoft-edge",
  );
  const found: string[] = [];
  for (const c of candidates) {
    if (c && fs.existsSync(c) && !found.includes(c)) {
      found.push(c);
    }
  }
  return found;
}

function generateValidWavBuffer(durationSec: number, freqHz: number, amplitude = 0.28): Buffer {
  const sampleRate = 44100;
  const numChannels = 2;
  const bitsPerSample = 16;
  const numSamples = Math.floor(sampleRate * durationSec);
  const blockAlign = (numChannels * bitsPerSample) / 8;
  const byteRate = sampleRate * blockAlign;
  const dataSize = numSamples * blockAlign;

  const buf = Buffer.alloc(44 + dataSize);
  buf.write("RIFF", 0, "ascii");
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write("WAVE", 8, "ascii");
  buf.write("fmt ", 12, "ascii");
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(numChannels, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(byteRate, 28);
  buf.writeUInt16LE(blockAlign, 32);
  buf.writeUInt16LE(bitsPerSample, 34);
  buf.write("data", 36, "ascii");
  buf.writeUInt32LE(dataSize, 40);

  let offset = 44;
  for (let i = 0; i < numSamples; i++) {
    const sample = Math.round(amplitude * 32767 * Math.sin((2 * Math.PI * freqHz * i) / sampleRate));
    buf.writeInt16LE(sample, offset);
    buf.writeInt16LE(sample, offset + 2);
    offset += 4;
  }
  return buf;
}

class StressCdpSession {
  private readonly ws: WebSocket;
  private nextId = 1;
  private readonly pending = new Map<
    number,
    { resolve: (val: any) => void; reject: (err: Error) => void }
  >();
  readonly runtimeExceptions: string[] = [];
  readonly consoleErrors: string[] = [];

  private constructor(ws: WebSocket) {
    this.ws = ws;
    this.ws.addEventListener("message", (ev) => {
      const raw = typeof ev.data === "string" ? ev.data : String(ev.data);
      let msg: any;
      try {
        msg = JSON.parse(raw);
      } catch {
        return;
      }
      if (typeof msg.id === "number") {
        const entry = this.pending.get(msg.id);
        if (!entry) return;
        this.pending.delete(msg.id);
        if (msg.error) {
          entry.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
        } else {
          entry.resolve(msg.result);
        }
        return;
      }
      if (msg.method === "Runtime.exceptionThrown") {
        const details = msg.params?.exceptionDetails;
        this.runtimeExceptions.push(
          details?.exception?.description || details?.text || "Runtime exception",
        );
      } else if (msg.method === "Runtime.consoleAPICalled" && msg.params?.type === "error") {
        const text = (msg.params.args ?? [])
          .map((a: any) => a?.value ?? a?.description ?? "")
          .join(" ");
        this.consoleErrors.push(text);
      } else if (msg.method === "Log.entryAdded" && msg.params?.entry?.level === "error") {
        this.consoleErrors.push(String(msg.params.entry.text || "Log error"));
      }
    });
  }

  static async connect(wsUrl: string): Promise<StressCdpSession> {
    const ws = new WebSocket(wsUrl);
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("CDP WebSocket connect timeout")), 8000);
      ws.addEventListener(
        "open",
        () => {
          clearTimeout(timer);
          resolve();
        },
        { once: true },
      );
      ws.addEventListener(
        "error",
        () => {
          clearTimeout(timer);
          reject(new Error("CDP WebSocket connection error"));
        },
        { once: true },
      );
    });
    return new StressCdpSession(ws);
  }

  send<T = any>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pending.delete(id)) {
          reject(new Error(`CDP timeout waiting for ${method}`));
        }
      }, 25_000);
      this.pending.set(id, {
        resolve: (v) => {
          clearTimeout(timer);
          resolve(v);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async evaluate<T = any>(expression: string, awaitPromise = true): Promise<T> {
    const res = await this.send("Runtime.evaluate", {
      expression,
      awaitPromise,
      returnByValue: true,
    });
    if (res?.exceptionDetails) {
      throw new Error(
        `Browser evaluate threw: ${
          res.exceptionDetails.exception?.description || res.exceptionDetails.text
        }`,
      );
    }
    return res?.result?.value as T;
  }

  close(): void {
    try {
      this.ws.close();
    } catch {
      // ignore
    }
  }
}

async function fetchJson(url: string): Promise<any> {
  return new Promise((resolve, reject) => {
    const req = http.get(url, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => {
        body += chunk;
      });
      res.on("end", () => {
        try {
          resolve(JSON.parse(body));
        } catch (err) {
          reject(err);
        }
      });
    });
    req.on("error", reject);
    req.setTimeout(3000, () => {
      req.destroy(new Error("HTTP JSON poll timeout"));
    });
  });
}

async function terminateProcessTree(proc: ChildProcess | null): Promise<void> {
  if (!proc || proc.exitCode !== null) return;
  const exitPromise = new Promise<void>((resolve) => {
    proc.once("exit", () => resolve());
  });
  if (process.platform === "win32" && typeof proc.pid === "number") {
    try {
      execFileSync("taskkill", ["/PID", String(proc.pid), "/T", "/F"], { stdio: "ignore" });
    } catch {
      try {
        proc.kill();
      } catch {
        // ignore
      }
    }
  } else {
    try {
      proc.kill("SIGKILL");
    } catch {
      // ignore
    }
  }
  await Promise.race([exitPromise, sleep(3000)]);
}

function resolveStressTempRoot(projectRoot: string): string {
  const workspaceParent = path.resolve(projectRoot, "..", "..");
  if (fs.existsSync(workspaceParent)) {
    return path.join(workspaceParent, "Temp", "volpitch-r5-stress");
  }
  return path.join(os.tmpdir(), "volpitch-r5-stress");
}

test("Round 5 stress #6: Live headless Chromium CDP stress under strict CSP (multi-element + Shadow DOM, 20-step fuzz, SPA detach/reattach live AnalyserNode, SPA src change A-B auto-clear)", async (t) => {
  const binaries = findLocalChromiumBinaries();
  if (binaries.length === 0) {
    t.skip("No local Chrome/Edge binary available on host");
    return;
  }

  const startMs = performance.now();
  const root = process.cwd();
  const distChromiumDir = path.join(root, "dist-chromium");
  if (!fs.existsSync(path.join(distChromiumDir, "manifest.json"))) {
    execFileSync(process.execPath, [path.join(root, "scripts", "build-extension.mjs")], {
      cwd: root,
      stdio: "inherit",
    });
  }

  const stressTempRoot = resolveStressTempRoot(root);
  const profileDir = path.join(stressTempRoot, "chrome-profile");

  const wavLong1 = generateValidWavBuffer(6.0, 440, 0.32);
  const wavLong2 = generateValidWavBuffer(6.0, 523.25, 0.32);
  const wavShort = generateValidWavBuffer(1.6, 330, 0.32);
  const wavBg = generateValidWavBuffer(3.0, 220, 0.25);

  const strictFixtureHtml = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>VolPitch Round 5 Strict CSP Stress Fixture</title>
</head>
<body>
  <div id="stage-a">
    <video id="bg-video" muted loop preload="auto" src="/bg.wav"></video>
    <audio id="main-audio" controls loop preload="auto" src="/tone-long.wav"></audio>
  </div>
  <div id="stage-b"></div>
  <div id="shadow-host"></div>
</body>
</html>`;

  let server: http.Server | null = null;
  let browserProc: ChildProcess | null = null;
  let browserCdp: StressCdpSession | null = null;
  let pageCdp: StressCdpSession | null = null;
  let popupCdp: StressCdpSession | null = null;

  fs.rmSync(stressTempRoot, { recursive: true, force: true });
  fs.mkdirSync(profileDir, { recursive: true });

  try {
    server = http.createServer((req, res) => {
      const urlPath = (req.url || "/").split("?")[0];
      if (urlPath === "/") {
        res.writeHead(200, {
          "Content-Type": "text/html; charset=utf-8",
          "Content-Security-Policy":
            "default-src 'none'; script-src 'none'; worker-src 'none'; media-src 'self' blob:",
          Connection: "close",
        });
        res.end(strictFixtureHtml);
        return;
      }
      if (urlPath === "/favicon.ico") {
        res.writeHead(204, { Connection: "close" });
        res.end();
        return;
      }
      const wavMap: Record<string, Buffer> = {
        "/tone-long.wav": wavLong1,
        "/tone-long-2.wav": wavLong2,
        "/tone-short.wav": wavShort,
        "/bg.wav": wavBg,
      };
      const wav = wavMap[urlPath ?? ""];
      if (wav) {
        res.writeHead(200, {
          "Content-Type": "audio/wav",
          "Content-Length": String(wav.length),
          "Accept-Ranges": "bytes",
          Connection: "close",
        });
        res.end(wav);
        return;
      }
      res.writeHead(404, { Connection: "close" });
      res.end();
    });

    await new Promise<void>((resolve, reject) => {
      server!.once("error", reject);
      server!.listen(0, "127.0.0.1", () => resolve());
    });
    const addr = server.address();
    assert.ok(addr && typeof addr === "object");
    const fixtureUrl = `http://127.0.0.1:${addr.port}/`;

    const browserBin = binaries[0]!;
    let stderrLog = "";
    let resolveWsPort: ((port: number) => void) | null = null;
    const wsPortPromise = new Promise<number>((resolve, reject) => {
      resolveWsPort = resolve;
      setTimeout(
        () => reject(new Error(`Timed out waiting for DevTools port. Stderr: ${stderrLog}`)),
        25_000,
      );
    });

    browserProc = spawn(
      browserBin,
      [
        "--headless=new",
        "--no-sandbox",
        "--disable-features=NetworkServiceSandbox,OptimizationHints,MediaRouter,Translate",
        "--remote-debugging-port=0",
        `--user-data-dir=${profileDir}`,
        `--disable-extensions-except=${distChromiumDir}`,
        `--load-extension=${distChromiumDir}`,
        "--enable-unsafe-extension-debugging",
        "--autoplay-policy=no-user-gesture-required",
        "--window-size=1280,800",
        "--no-proxy-server",
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-gpu",
        "--disable-background-networking",
        "--disable-component-update",
        "--password-store=basic",
        "--no-pings",
        "--disable-sync",
        "--disable-default-apps",
        "about:blank",
      ],
      { stdio: ["ignore", "ignore", "pipe"] },
    );

    browserProc.stderr?.setEncoding("utf8");
    browserProc.stderr?.on("data", (chunk: string) => {
      stderrLog += chunk;
      const m = /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//.exec(stderrLog);
      if (m && resolveWsPort) {
        const port = Number.parseInt(m[1]!, 10);
        const done = resolveWsPort;
        resolveWsPort = null;
        done(port);
      }
    });

    const debugPort = await wsPortPromise;
    const versionInfo = await fetchJson(`http://127.0.0.1:${debugPort}/json/version`);
    browserCdp = await StressCdpSession.connect(versionInfo.webSocketDebuggerUrl);

    let pageWsUrl = "";
    let extensionId = "";
    for (let i = 0; i < 30; i++) {
      const targets = await fetchJson(`http://127.0.0.1:${debugPort}/json/list`);
      if (Array.isArray(targets)) {
        for (const item of targets) {
          if (
            !pageWsUrl &&
            item.type === "page" &&
            typeof item.url === "string" &&
            !item.url.startsWith("chrome-extension://") &&
            typeof item.webSocketDebuggerUrl === "string"
          ) {
            pageWsUrl = item.webSocketDebuggerUrl;
          }
          if (
            !extensionId &&
            item.type === "service_worker" &&
            typeof item.url === "string" &&
            item.url.startsWith("chrome-extension://") &&
            item.url.endsWith("/background.js") &&
            typeof item.webSocketDebuggerUrl === "string"
          ) {
            const m = /^chrome-extension:\/\/([a-z]{32})\/background\.js$/.exec(item.url);
            if (m) {
              let probe: StressCdpSession | null = null;
              try {
                probe = await StressCdpSession.connect(item.webSocketDebuggerUrl);
                const shortName = await probe.evaluate<string>(
                  'chrome?.runtime?.getManifest?.()?.short_name || ""',
                  false,
                );
                if (shortName === "VolPitch") extensionId = m[1]!;
              } catch {
                // ignore
              } finally {
                probe?.close();
              }
            }
          }
        }
      }
      if (pageWsUrl && extensionId) break;
      await sleep(120);
    }

    if (!extensionId) {
      const loaded = await browserCdp.send<{ id?: string }>("Extensions.loadUnpacked", {
        path: distChromiumDir,
      });
      if (loaded?.id) extensionId = loaded.id;
    }
    assert.ok(pageWsUrl, "Failed to discover page target");
    assert.ok(extensionId, "Failed to load VolPitch extension");

    pageCdp = await StressCdpSession.connect(pageWsUrl);
    await pageCdp.send("Runtime.enable");
    await pageCdp.send("Log.enable");
    await pageCdp.send("Page.enable");

    const nav = await pageCdp.send<{ errorText?: string }>("Page.navigate", { url: fixtureUrl });
    assert.equal(nav?.errorText, undefined);

    for (let i = 0; i < 60; i++) {
      const ready = await pageCdp.evaluate<boolean>(
        'document.readyState === "complete" && Boolean(document.getElementById("main-audio"))',
        false,
      );
      if (ready) break;
      await sleep(80);
    }

    // Mount open Shadow DOM <audio> and start playing both muted #bg-video and unmuted #main-audio
    const setupInfo = await pageCdp.evaluate<{
      bgPaused: boolean;
      mainPaused: boolean;
      mainDur: number;
      shadowDur: number;
    }>(
      `(async () => {
        const host = document.getElementById("shadow-host");
        const shadow = host.attachShadow({ mode: "open" });
        const shadowAudio = document.createElement("audio");
        shadowAudio.id = "shadow-audio";
        shadowAudio.loop = true;
        shadowAudio.preload = "auto";
        shadowAudio.src = "/bg.wav";
        shadow.appendChild(shadowAudio);

        const waitReady = (el) =>
          el.readyState >= 2
            ? Promise.resolve()
            : new Promise((resolve, reject) => {
                const timer = setTimeout(() => reject(new Error("Media load timeout: " + el.id)), 8000);
                el.addEventListener("canplay", () => { clearTimeout(timer); resolve(); }, { once: true });
                el.addEventListener("error", () => { clearTimeout(timer); reject(new Error("Media decode error: " + el.id)); }, { once: true });
              });

        const bgVideo = document.getElementById("bg-video");
        const mainAudio = document.getElementById("main-audio");
        await Promise.all([waitReady(bgVideo), waitReady(mainAudio), waitReady(shadowAudio)]);
        await bgVideo.play();
        await mainAudio.play();
        await new Promise((r) => setTimeout(r, 120));
        return {
          bgPaused: bgVideo.paused,
          mainPaused: mainAudio.paused,
          mainDur: mainAudio.duration,
          shadowDur: shadowAudio.duration,
        };
      })()`,
      true,
    );
    assert.equal(setupInfo.bgPaused, false);
    assert.equal(setupInfo.mainPaused, false);
    assert.ok(setupInfo.mainDur > 5.5 && setupInfo.mainDur < 6.5);
    assert.ok(setupInfo.shadowDur > 2.5 && setupInfo.shadowDur < 3.5);

    // Open extension popup target to obtain chrome.runtime messaging context
    const created = await browserCdp.send<{ targetId: string }>("Target.createTarget", {
      url: `chrome-extension://${extensionId}/popup.html`,
      background: true,
    });
    let popupWsUrl = "";
    for (let i = 0; i < 30; i++) {
      const targets = await fetchJson(`http://127.0.0.1:${debugPort}/json/list`);
      const match = (targets as any[]).find(
        (item) => item.id === created.targetId && typeof item.webSocketDebuggerUrl === "string",
      );
      if (match) {
        popupWsUrl = match.webSocketDebuggerUrl;
        break;
      }
      await sleep(100);
    }
    assert.ok(popupWsUrl);
    popupCdp = await StressCdpSession.connect(popupWsUrl);
    await popupCdp.send("Runtime.enable");
    await popupCdp.send("Log.enable");

    let fxTabId = -1;
    let initStatus: MediaStatusSnapshot | null = null;
    for (let i = 0; i < 40; i++) {
      const probe = await popupCdp.evaluate<{ tabId: number; status: MediaStatusSnapshot | null }>(
        `(async () => {
          if (!globalThis.chrome?.tabs?.query) return { tabId: -1, status: null };
          const tabs = await chrome.tabs.query({});
          const fx = tabs.find((t) => t.url && t.url.startsWith(${JSON.stringify(fixtureUrl)}));
          if (!fx?.id) return { tabId: -1, status: null };
          const res = await chrome.runtime.sendMessage({
            type: "VOLPITCH_BG_GET_TAB_STATE",
            tabId: fx.id
          });
          return { tabId: fx.id, status: res?.data?.status ?? null };
        })()`,
        true,
      );
      if (probe?.tabId >= 0 && probe.status && probe.status.mediaCount === 3) {
        fxTabId = probe.tabId;
        initStatus = probe.status;
        break;
      }
      await sleep(120);
    }

    assert.ok(fxTabId >= 0, "Fixture tabId must resolve");
    assert.ok(initStatus, "Initial tab status must resolve");

    // ------------------------------------------------------------------------
    // 6A. Multi-element chaos: muted <video> + unmuted <audio> + open Shadow DOM <audio>
    // ------------------------------------------------------------------------
    assert.equal(initStatus.mediaCount, 3, "Must discover muted <video>, light <audio>, AND open Shadow DOM <audio>");
    assert.equal(initStatus.attachedCount, 0, "Lazy zero-hijack keeps AudioContext uninitialized on flat open");
    assert.ok(
      initStatus.duration > 5.5 && initStatus.duration < 6.5,
      `Primary selector must pick unmuted #main-audio (~6s), NOT muted #bg-video (~3s); got duration=${initStatus.duration}`,
    );

    // Pause #main-audio and play open Shadow DOM #shadow-audio unmuted -> primary shifts to ~3.0s Shadow DOM audio!
    await pageCdp.evaluate(
      `(async () => {
        document.getElementById("main-audio").pause();
        const shadowAudio = document.getElementById("shadow-host").shadowRoot.getElementById("shadow-audio");
        await shadowAudio.play();
      })()`,
      true,
    );
    const shadowPrimary = await popupCdp.evaluate<MediaStatusSnapshot>(
      `(async () => {
        const res = await chrome.runtime.sendMessage({ type: "VOLPITCH_BG_POLL_STATUS", tabId: ${fxTabId} });
        return res.data;
      })()`,
      true,
    );
    assert.ok(
      shadowPrimary.duration > 2.5 && shadowPrimary.duration < 3.5,
      `Primary must dynamically follow unmuted open Shadow DOM <audio> (~3s), got ${shadowPrimary.duration}`,
    );

    // Switch back to #main-audio
    await pageCdp.evaluate(
      `(async () => {
        const shadowAudio = document.getElementById("shadow-host").shadowRoot.getElementById("shadow-audio");
        shadowAudio.pause();
        await document.getElementById("main-audio").play();
      })()`,
      true,
    );

    // ------------------------------------------------------------------------
    // 6B. Rapid 20-step slider/pitch/speed/EQ/mono/reset fuzzing on live Web Audio graph
    // ------------------------------------------------------------------------
    const fuzzSteps: AudioSettings[] = [
      { volume: 220, muted: false, semitones: 4, cents: 0, speed: 1.25, eq: { bass: 4, mid: 0, treble: 2 }, mono: false, limiter: true, presetId: "custom" },
      { volume: 600, muted: false, semitones: 12, cents: 50, speed: 4.0, eq: { bass: 12, mid: 12, treble: 12 }, mono: true, limiter: true, presetId: "custom" },
      { volume: 150, muted: false, semitones: -12, cents: -50, speed: 0.25, eq: { bass: -12, mid: -12, treble: -12 }, mono: false, limiter: false, presetId: "custom" },
      { volume: 0, muted: true, semitones: 7, cents: -25, speed: 2.0, eq: { bass: 6, mid: -3, treble: 5 }, mono: true, limiter: true, presetId: "custom" },
      { volume: 350, muted: false, semitones: -5, cents: 30, speed: 0.75, eq: { bass: -4, mid: 5, treble: 2 }, mono: true, limiter: true, presetId: "custom" },
      { volume: 80, muted: false, semitones: 0, cents: -32, speed: 1.5, eq: { bass: 0, mid: 0, treble: 0 }, mono: false, limiter: true, presetId: "custom" },
      { volume: 420, muted: false, semitones: 9, cents: 15, speed: 1.75, eq: { bass: 8, mid: -6, treble: 4 }, mono: false, limiter: false, presetId: "custom" },
      { volume: 100, muted: false, semitones: 0, cents: 0, speed: 1.0, eq: { bass: 0, mid: 0, treble: 0 }, mono: false, limiter: true, presetId: "flat" },
      { volume: 500, muted: false, semitones: -11, cents: 45, speed: 3.0, eq: { bass: 10, mid: 5, treble: -8 }, mono: true, limiter: true, presetId: "custom" },
      { volume: 250, muted: false, semitones: 11, cents: -45, speed: 0.5, eq: { bass: -8, mid: 8, treble: 10 }, mono: false, limiter: true, presetId: "custom" },
      { volume: 180, muted: false, semitones: 0, cents: 0, speed: 1.0, eq: { bass: -4, mid: 5, treble: 2 }, mono: false, limiter: true, presetId: "voice" },
      { volume: 300, muted: false, semitones: -3, cents: 0, speed: 1.2, eq: { bass: 7, mid: 0, treble: 1 }, mono: true, limiter: true, presetId: "custom" },
      { volume: 50, muted: false, semitones: 6, cents: 20, speed: 0.85, eq: { bass: 3, mid: -2, treble: -4 }, mono: false, limiter: false, presetId: "custom" },
      { volume: 590, muted: false, semitones: -8, cents: -15, speed: 2.5, eq: { bass: -10, mid: 10, treble: -10 }, mono: true, limiter: true, presetId: "custom" },
      { volume: 100, muted: true, semitones: 0, cents: 0, speed: 1.0, eq: { bass: 0, mid: 0, treble: 0 }, mono: false, limiter: true, presetId: "custom" },
      { volume: 260, muted: false, semitones: 5, cents: -10, speed: 1.35, eq: { bass: 5, mid: 3, treble: 3 }, mono: false, limiter: true, presetId: "custom" },
      { volume: 400, muted: false, semitones: -6, cents: 10, speed: 1.0, eq: { bass: 0, mid: -5, treble: 6 }, mono: true, limiter: true, presetId: "custom" },
      { volume: 130, muted: false, semitones: 2, cents: 0, speed: 1.1, eq: { bass: 7, mid: 0, treble: 1 }, mono: false, limiter: true, presetId: "custom" },
      { volume: 320, muted: false, semitones: -2, cents: 25, speed: 0.9, eq: { bass: -2, mid: 4, treble: -1 }, mono: false, limiter: true, presetId: "custom" },
      { volume: 240, muted: false, semitones: 3, cents: 0, speed: 1.0, eq: { bass: 2, mid: 1, treble: 2 }, mono: false, limiter: true, presetId: "custom" },
    ];
    assert.equal(fuzzSteps.length, 20);

    const fuzzResult = await popupCdp.evaluate<{
      okCount: number;
      lastStatus: MediaStatusSnapshot;
      resetStatus: MediaStatusSnapshot;
    }>(
      `(async () => {
        const steps = ${JSON.stringify(fuzzSteps)};
        let okCount = 0;
        let lastStatus = null;
        for (const s of steps) {
          const res = await chrome.runtime.sendMessage({
            type: "VOLPITCH_BG_UPDATE_SETTINGS",
            tabId: ${fxTabId},
            settings: s
          });
          if (res?.ok && res.data?.status && Number.isFinite(res.data.status.meter.rms)) {
            okCount++;
            lastStatus = res.data.status;
          }
        }
        const resetRes = await chrome.runtime.sendMessage({
          type: "VOLPITCH_BG_RESET_TAB",
          tabId: ${fxTabId}
        });
        return { okCount, lastStatus, resetStatus: resetRes?.data?.status };
      })()`,
      true,
    );
    assert.equal(fuzzResult.okCount, 20, "All 20 rapid live Web Audio fuzz steps must succeed cleanly");
    assert.equal(fuzzResult.lastStatus.attachedCount, 3, "All 3 media elements (including Shadow DOM) must attach");
    assert.equal(fuzzResult.lastStatus.pitchActive, true);
    assert.equal(fuzzResult.lastStatus.audioContextState, "running");
    assert.equal(fuzzResult.resetStatus.pitchActive, false, "Reset after fuzz must bypass pitch shifter");

    // ------------------------------------------------------------------------
    // 6C. SPA detach/reattach of playing <audio> confirming live non-silent AnalyserNode output
    // ------------------------------------------------------------------------
    await popupCdp.evaluate(
      `chrome.runtime.sendMessage({
        type: "VOLPITCH_BG_UPDATE_SETTINGS",
        tabId: ${fxTabId},
        settings: ${JSON.stringify({ ...cloneDefaultSettings(), volume: 260, semitones: 3 })}
      })`,
      true,
    );

    const waitForActiveMeter = async (label: string): Promise<MediaStatusSnapshot> => {
      let last: MediaStatusSnapshot | null = null;
      for (let i = 0; i < 30; i++) {
        const st = await popupCdp!.evaluate<MediaStatusSnapshot>(
          `(async () => {
            const res = await chrome.runtime.sendMessage({ type: "VOLPITCH_BG_POLL_STATUS", tabId: ${fxTabId} });
            return res.data;
          })()`,
          true,
        );
        last = st;
        if (st?.audioContextState === "running" && st.meter.active && st.meter.rms > 0.01) {
          return st;
        }
        await sleep(100);
      }
      throw new Error(`Expected live non-silent AnalyserNode output (${label}), got ${JSON.stringify(last)}`);
    };

    const meterBeforeDetach = await waitForActiveMeter("before SPA detach");
    assert.equal(meterBeforeDetach.attachedCount, 3);

    // Detach #main-audio from DOM -> verify tracked/attached count drops to 2
    await pageCdp.evaluate(
      `(() => {
        const a = document.getElementById("main-audio");
        window.__detachedMainAudio = a;
        a.remove();
      })()`,
      false,
    );
    let afterDetach: MediaStatusSnapshot | null = null;
    for (let i = 0; i < 20; i++) {
      afterDetach = await popupCdp.evaluate<MediaStatusSnapshot>(
        `(async () => (await chrome.runtime.sendMessage({ type: "VOLPITCH_BG_POLL_STATUS", tabId: ${fxTabId} })).data)()`,
        true,
      );
      if (afterDetach.mediaCount === 2 && afterDetach.attachedCount === 2) break;
      await sleep(80);
    }
    assert.equal(afterDetach?.mediaCount, 2, "Detached <audio> must be pruned from tracked media");
    assert.equal(afterDetach?.attachedCount, 2);

    // Re-attach the SAME <audio> into #stage-b and resume playback -> live AnalyserNode MUST output non-silent audio!
    await pageCdp.evaluate(
      `(async () => {
        const a = window.__detachedMainAudio;
        document.getElementById("stage-b").appendChild(a);
        await a.play();
      })()`,
      true,
    );
    const meterAfterReattach = await waitForActiveMeter("after SPA re-attach");
    assert.equal(meterAfterReattach.mediaCount, 3);
    assert.equal(meterAfterReattach.attachedCount, 3, "Re-attached <audio> must reconnect existing MediaElementAudioSourceNode");
    assert.ok(meterAfterReattach.meter.rms > 0.01, "Re-attached <audio> must produce live non-silent audio");

    // ------------------------------------------------------------------------
    // 6D. SPA src change clearing stale A-B loop cleanly (both shorter clip & same-length clip!)
    // ------------------------------------------------------------------------
    await pageCdp.evaluate(
      `(() => {
        const a = document.getElementById("main-audio");
        a.currentTime = 3.2;
      })()`,
      false,
    );
    await popupCdp.evaluate(
      `chrome.runtime.sendMessage({ type: "VOLPITCH_BG_AB_ACTION", tabId: ${fxTabId}, action: { kind: "set-a" } })`,
      true,
    );
    await pageCdp.evaluate(
      `(() => {
        const a = document.getElementById("main-audio");
        a.currentTime = 5.0;
      })()`,
      false,
    );
    const abActive = await popupCdp.evaluate<MediaStatusSnapshot>(
      `(async () => (await chrome.runtime.sendMessage({ type: "VOLPITCH_BG_AB_ACTION", tabId: ${fxTabId}, action: { kind: "set-b" } })).data)()`,
      true,
    );
    assert.equal(
      abActive.abLoop.enabled,
      true,
      `Expected A-B loop enabled after set-a/set-b, got full status: ${JSON.stringify(abActive)}`,
    );
    assert.ok((abActive.abLoop.aTime ?? 0) >= 3.0);
    assert.ok((abActive.abLoop.bTime ?? 0) >= 4.8);

    // Swap SAME <audio> element to shorter 1.6s track -> stale A=3.2/B=5.0 loop MUST auto-clear!
    await pageCdp.evaluate(
      `(async () => {
        const a = document.getElementById("main-audio");
        a.src = "/tone-short.wav";
        a.load();
        await new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error("Short WAV load timeout")), 8000);
          a.addEventListener("canplay", () => { clearTimeout(timer); resolve(); }, { once: true });
          a.addEventListener("error", () => { clearTimeout(timer); reject(new Error("Short WAV error")); }, { once: true });
        });
        await a.play();
        await new Promise((r) => setTimeout(r, 200));
      })()`,
      true,
    );
    const afterShortSrc = await popupCdp.evaluate<MediaStatusSnapshot>(
      `(async () => (await chrome.runtime.sendMessage({ type: "VOLPITCH_BG_POLL_STATUS", tabId: ${fxTabId} })).data)()`,
      true,
    );
    assert.deepEqual(
      afterShortSrc.abLoop,
      createEmptyAbLoop(),
      "SPA src swap to shorter clip MUST auto-clear stale A-B loop",
    );
    assert.ok(afterShortSrc.duration > 1.3 && afterShortSrc.duration < 1.9);
    assert.equal(afterShortSrc.playing, true);

    // Also verify swapping to ANOTHER 6.0s clip (same duration, different src) STILL auto-clears stale A-B loop!
    await pageCdp.evaluate(
      `(async () => {
        const a = document.getElementById("main-audio");
        a.src = "/tone-long.wav";
        a.load();
        await new Promise((resolve) => a.addEventListener("canplay", resolve, { once: true }));
        await a.play();
        a.currentTime = 1.0;
      })()`,
      true,
    );
    await popupCdp.evaluate(
      `chrome.runtime.sendMessage({ type: "VOLPITCH_BG_AB_ACTION", tabId: ${fxTabId}, action: { kind: "set-a" } })`,
      true,
    );
    await pageCdp.evaluate(`document.getElementById("main-audio").currentTime = 3.0;`, false);
    const abLong = await popupCdp.evaluate<MediaStatusSnapshot>(
      `(async () => (await chrome.runtime.sendMessage({ type: "VOLPITCH_BG_AB_ACTION", tabId: ${fxTabId}, action: { kind: "set-b" } })).data)()`,
      true,
    );
    assert.equal(abLong.abLoop.enabled, true);

    await pageCdp.evaluate(
      `(async () => {
        const a = document.getElementById("main-audio");
        a.src = "/tone-long-2.wav";
        a.load();
        await new Promise((resolve) => a.addEventListener("canplay", resolve, { once: true }));
        await a.play();
      })()`,
      true,
    );
    const afterSameDurSrcSwap = await popupCdp.evaluate<MediaStatusSnapshot>(
      `(async () => (await chrome.runtime.sendMessage({ type: "VOLPITCH_BG_POLL_STATUS", tabId: ${fxTabId} })).data)()`,
      true,
    );
    assert.deepEqual(
      afterSameDurSrcSwap.abLoop,
      createEmptyAbLoop(),
      "SPA src swap to another same-duration track MUST ALSO auto-clear stale A-B loop",
    );

    // Assert ZERO runtime exceptions & ZERO console/CSP errors on strict-CSP page & popup!
    assert.deepEqual(pageCdp.runtimeExceptions, [], "Zero runtime exceptions under strict CSP");
    assert.deepEqual(pageCdp.consoleErrors, [], "Zero console/CSP errors under strict CSP");
    assert.deepEqual(popupCdp.runtimeExceptions, [], "Zero runtime exceptions on popup UI");
    assert.deepEqual(popupCdp.consoleErrors, [], "Zero console errors on popup UI");

    const elapsedMs = performance.now() - startMs;
    console.log(
      `[Round 5 Benchmark] Live Chromium strict-CSP CDP stress (3 media + Shadow DOM + 20-step fuzz + SPA reattach RMS=${meterAfterReattach.meter.rms.toFixed(3)} + SPA src A-B clear): ${elapsedMs.toFixed(0)} ms`,
    );
  } finally {
    popupCdp?.close();
    pageCdp?.close();
    browserCdp?.close();
    await terminateProcessTree(browserProc);
    if (server) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
    }
    fs.rmSync(stressTempRoot, {
      recursive: true,
      force: true,
      maxRetries: 15,
      retryDelay: 150,
    });
    assert.equal(
      fs.existsSync(stressTempRoot),
      false,
      `Temporary Round 5 stress profile directory MUST be deleted: ${stressTempRoot}`,
    );
  }
});

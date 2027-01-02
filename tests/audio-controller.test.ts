import assert from "node:assert/strict";
import test from "node:test";
import { FourPhasePitchShifter } from "../src/audio/pitch-shifter.js";
import { CONTROLLER_GLOBAL_KEY, VolPitchTabController } from "../src/content/audio-controller.js";
import { cloneDefaultSettings } from "../src/shared/presets.js";

/* eslint-disable @typescript-eslint/no-explicit-any */

interface ParamRecord {
  value: number;
  lastTarget: number;
  calls: string[];
}

function createFakeAudioParam(initial = 0): any {
  const rec: ParamRecord = { value: initial, lastTarget: initial, calls: [] };
  return {
    _rec: rec,
    get value() {
      return rec.value;
    },
    setValueAtTime(v: number, t: number) {
      rec.value = v;
      rec.lastTarget = v;
      rec.calls.push(`setValueAtTime(${v},${t})`);
    },
    setTargetAtTime(v: number, t: number, tau: number) {
      rec.value = v;
      rec.lastTarget = v;
      rec.calls.push(`setTargetAtTime(${v},${t},${tau})`);
    },
    cancelScheduledValues(t: number) {
      rec.calls.push(`cancelScheduledValues(${t})`);
    },
    cancelAndHoldAtTime(t: number) {
      rec.calls.push(`cancelAndHoldAtTime(${t})`);
    },
  };
}

class FakeAudioNode {
  readonly kind: string;
  readonly connections = new Set<any>();
  disconnectedAll = false;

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
      this.disconnectedAll = true;
    }
  }
}

interface FakeMediaListenerEntry {
  type: string;
  fn: () => void;
  signal?: AbortSignal;
}

function createFakeMediaElement(opts: {
  src: string;
  paused?: boolean;
  volume?: number;
  muted?: boolean;
  crossOrigin?: string | null;
  duration?: number;
  currentTime?: number;
}) {
  const listeners: FakeMediaListenerEntry[] = [];
  const el: any = {
    isConnected: true,
    currentSrc: opts.src,
    src: opts.src,
    srcObject: null,
    paused: opts.paused ?? false,
    ended: false,
    muted: opts.muted ?? false,
    volume: opts.volume ?? 1,
    readyState: 4,
    duration: opts.duration ?? 120,
    currentTime: opts.currentTime ?? 10,
    playbackRate: 1.0,
    preservesPitch: true,
    _listeners: listeners,
    getAttribute(name: string) {
      if (name === "src") return opts.src;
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
  };
  return el;
}

interface FakeEnvState {
  audioCtxInstances: any[];
  docListeners: FakeMediaListenerEntry[];
  runtimeListeners: Set<any>;
  restore: () => void;
}

function installFakeBrowserEnv(mediaElements: any[], origin = "https://player.example"): FakeEnvState {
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
  const docListeners: FakeMediaListenerEntry[] = [];
  const runtimeListeners = new Set<any>();

  class FakeAudioContext {
    state = "running";
    currentTime = 1.0;
    sampleRate = 48_000;
    destination = new FakeAudioNode("destination");
    closed = false;
    gains: any[] = [];
    bufferSources: any[] = [];
    mediaSources: any[] = [];
    private readonly boundMediaElements = new WeakSet<any>();

    constructor() {
      audioCtxInstances.push(this);
    }

    createGain() {
      const node: any = new FakeAudioNode("gain");
      node.gain = createFakeAudioParam(1);
      node.channelCount = 2;
      node.channelCountMode = "max";
      node.channelInterpretation = "speakers";
      this.gains.push(node);
      return node;
    }

    createBiquadFilter() {
      const node: any = new FakeAudioNode("biquad");
      node.type = "lowshelf";
      node.frequency = createFakeAudioParam(1000);
      node.Q = createFakeAudioParam(1);
      node.gain = createFakeAudioParam(0);
      return node;
    }

    createDynamicsCompressor() {
      const node: any = new FakeAudioNode("compressor");
      node.threshold = createFakeAudioParam(-1);
      node.knee = createFakeAudioParam(6);
      node.ratio = createFakeAudioParam(12);
      node.attack = createFakeAudioParam(0.003);
      node.release = createFakeAudioParam(0.05);
      return node;
    }

    createAnalyser() {
      const node: any = new FakeAudioNode("analyser");
      node.fftSize = 256;
      node.smoothingTimeConstant = 0.72;
      node.getFloatTimeDomainData = (buf: Float32Array) => {
        buf.fill(0);
      };
      return node;
    }

    createDelay() {
      const node: any = new FakeAudioNode("delay");
      node.delayTime = createFakeAudioParam(0);
      return node;
    }

    createChannelSplitter() {
      const node: any = new FakeAudioNode("splitter");
      node.channelCount = 8;
      node.channelCountMode = "explicit";
      node.channelInterpretation = "discrete";
      return node;
    }

    createBuffer(channels: number, length: number) {
      return {
        numberOfChannels: channels,
        length,
        copyToChannel() {},
      };
    }

    createBufferSource() {
      const node: any = new FakeAudioNode("bufferSource");
      node.buffer = null;
      node.loop = false;
      node.playbackRate = createFakeAudioParam(1);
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
      if (this.boundMediaElements.has(el)) {
        throw new Error(
          "InvalidStateError: HTMLMediaElement already connected previously to a MediaElementAudioSourceNode",
        );
      }
      this.boundMediaElements.add(el);
      const node: any = new FakeAudioNode("mediaSource");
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

  g.location = { origin };
  g.AudioContext = FakeAudioContext;
  g.MutationObserver = undefined;
  g.window = {
    setInterval: globalThis.setInterval.bind(globalThis),
    clearInterval: globalThis.clearInterval.bind(globalThis),
  };
  g.document = {
    documentElement: null,
    querySelectorAll(selector: string) {
      if (selector === "video, audio") return mediaElements.filter((el) => el.isConnected);
      return [];
    },
    addEventListener(type: string, fn: () => void, options?: { signal?: AbortSignal }) {
      docListeners.push({ type, fn, signal: options?.signal });
    },
  };
  g.browser = undefined;
  g.chrome = {
    runtime: {
      id: "test-volpitch-ext",
      onMessage: {
        addListener(fn: any) {
          runtimeListeners.add(fn);
        },
        removeListener(fn: any) {
          runtimeListeners.delete(fn);
        },
      },
    },
  };

  return {
    audioCtxInstances,
    docListeners,
    runtimeListeners,
    restore() {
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

test("Round 3 controller: lazy zero-hijack attach keeps AudioContext uninitialized until DSP engaged", () => {
  const video = createFakeMediaElement({ src: "https://player.example/clip.mp4", paused: false });
  const env = installFakeBrowserEnv([video]);

  try {
    const ctrl = new VolPitchTabController();

    // Flat status check MUST NOT create AudioContext or call createMediaElementSource
    const initial = ctrl.getStatus();
    assert.equal(env.audioCtxInstances.length, 0, "AudioContext must remain uninitialized on flat getStatus()");
    assert.equal(initial.audioContextState, "uninitialized");
    assert.equal(initial.mediaCount, 1);
    assert.equal(initial.attachedCount, 0);
    assert.equal(initial.corsDegraded, false);
    assert.equal(initial.playing, true);

    // Pure playback speed change uses native playbackRate without hijacking Web Audio
    const speedOnly = ctrl.applySettings({ ...cloneDefaultSettings(), speed: 1.5 });
    assert.equal(video.playbackRate, 1.5);
    assert.equal(video.preservesPitch, true);
    assert.equal(env.audioCtxInstances.length, 0, "Pure speed control must not create AudioContext");
    assert.equal(speedOnly.audioContextState, "uninitialized");

    // Engaging 200% volume immediately initializes AudioContext and attaches element
    const boosted = ctrl.applySettings({ ...cloneDefaultSettings(), volume: 200 });
    assert.equal(env.audioCtxInstances.length, 1);
    assert.equal(boosted.audioContextState, "running");
    assert.equal(boosted.attachedCount, 1);
    assert.equal(env.audioCtxInstances[0].mediaSources.length, 1);

    ctrl.dispose();
  } finally {
    env.restore();
  }
});

test("Round 3 controller: predictive CORS safety reports corsDegraded without mutating native media volume", () => {
  const crossOriginAudio = createFakeMediaElement({
    src: "https://cdn.third-party.example/stream.mp3",
    crossOrigin: null,
    volume: 0.45,
    muted: false,
    paused: false,
  });
  const env = installFakeBrowserEnv([crossOriginAudio], "https://app.example");

  try {
    const ctrl = new VolPitchTabController();
    const status = ctrl.getStatus();
    assert.equal(env.audioCtxInstances.length, 0);
    assert.equal(status.audioContextState, "uninitialized");
    assert.equal(status.mediaCount, 1);
    assert.equal(status.corsDegraded, true);
    assert.equal(status.corsDegradedCount, 1);
    assert.equal(crossOriginAudio.volume, 0.45, "Untouched page native volume must not be overwritten");
    assert.equal(crossOriginAudio.muted, false, "Untouched page native mute state must not be overwritten");

    ctrl.dispose();
  } finally {
    env.restore();
  }
});

test("Round 3 controller: flat reset smoothly bypasses limiter for 100% bit-transparency and re-engages on boost", () => {
  const video = createFakeMediaElement({ src: "https://player.example/track.mp4", paused: false });
  const env = installFakeBrowserEnv([video]);

  try {
    const ctrl = new VolPitchTabController();

    // Boost to 250% -> limiter wet = 1, dry = 0
    ctrl.applySettings({ ...cloneDefaultSettings(), volume: 250, limiter: true });
    const ctx = env.audioCtxInstances[0];
    // Node creation order in ensureAudioGraph:
    // 0: masterInput, 1..5: pitchShifter gains (input, output, bypass, wetIn, wetOut),
    // 6: stereoGate, 7: monoSum, 8: monoGate, 9: volumeGain, 10: limiterWet, 11: limiterDry
    const volumeGain = ctx.gains[9];
    const limiterWet = ctx.gains[10];
    const limiterDry = ctx.gains[11];

    assert.equal(volumeGain.gain._rec.lastTarget, 2.5);
    assert.equal(limiterWet.gain._rec.lastTarget, 1);
    assert.equal(limiterDry.gain._rec.lastTarget, 0);

    // Reset back to flat -> limiter smoothly bypassed (wet -> 0, dry -> 1)
    ctrl.resetAll();
    assert.equal(volumeGain.gain._rec.lastTarget, 1);
    assert.equal(limiterWet.gain._rec.lastTarget, 0, "Flat reset must bypass limiter wet path");
    assert.equal(limiterDry.gain._rec.lastTarget, 1, "Flat reset must enable bit-transparent dry path");

    // Re-engaging via positive EQ boost automatically re-engages limiter
    ctrl.applySettings({
      ...cloneDefaultSettings(),
      eq: { bass: 4, mid: 0, treble: 0 },
      limiter: true,
    });
    assert.equal(limiterWet.gain._rec.lastTarget, 1);
    assert.equal(limiterDry.gain._rec.lastTarget, 0);

    // Explicitly turning limiter toggle OFF bypasses limiter even at 300% boost
    ctrl.applySettings({ ...cloneDefaultSettings(), volume: 300, limiter: false });
    assert.equal(limiterWet.gain._rec.lastTarget, 0);
    assert.equal(limiterDry.gain._rec.lastTarget, 1);

    ctrl.dispose();
  } finally {
    env.restore();
  }
});

test("Round 3 controller: dispose() aborts all listeners, disposes pitchShifter without silencing bound video, and clears global key", () => {
  const video = createFakeMediaElement({ src: "https://player.example/concert.mp4", paused: false });
  const env = installFakeBrowserEnv([video]);

  try {
    const ctrl = new VolPitchTabController();
    (globalThis as Record<string, unknown>)[CONTROLLER_GLOBAL_KEY] = ctrl;

    // Engage pitch shift (+4st) + speed (1.5x) so AudioContext, modulator, and listeners are all live
    ctrl.applySettings({ ...cloneDefaultSettings(), semitones: 4, speed: 1.5 });
    const ctx = env.audioCtxInstances[0];
    const masterInput = ctx.gains[0];
    const modulator = ctx.bufferSources[0];
    assert.equal(modulator.started, true);
    assert.equal(modulator.stopped, false);
    assert.ok(env.docListeners.length >= 2);
    assert.ok(video._listeners.length >= 4);
    assert.equal(env.runtimeListeners.size, 1);
    assert.ok(video._listeners.every((l: FakeMediaListenerEntry) => l.signal && !l.signal.aborted));

    // Dispose!
    ctrl.dispose();

    // 1. AbortController aborted ALL document + media element listeners
    assert.ok(env.docListeners.every((l) => l.signal?.aborted === true));
    assert.ok(video._listeners.every((l: FakeMediaListenerEntry) => l.signal?.aborted === true));
    // 2. Runtime message listener removed & global singleton handle deleted
    assert.equal(env.runtimeListeners.size, 0);
    assert.equal((globalThis as Record<string, unknown>)[CONTROLLER_GLOBAL_KEY], undefined);
    // 3. Pitch shifter modulator cleanly stopped & freed
    assert.equal(modulator.stopped, true);
    // 4. Bound video stays audible via direct masterInput -> ctx.destination passthrough (NEVER silenced!)
    assert.equal(masterInput.connections.has(ctx.destination), true);
    assert.equal(ctx.closed, false, "AudioContext stays open in passthrough mode while media source is bound");
    // 5. Playback rate restored to 1.0 on reset/dispose
    assert.equal(video.playbackRate, 1.0);
  } finally {
    env.restore();
  }
});

test("Round 3 controller: dispose() closes AudioContext cleanly when no media element remains connected", () => {
  const video = createFakeMediaElement({ src: "https://player.example/short.mp4", paused: false });
  const env = installFakeBrowserEnv([video]);

  try {
    const ctrl = new VolPitchTabController();
    ctrl.applySettings({ ...cloneDefaultSettings(), volume: 180 });
    const ctx = env.audioCtxInstances[0];
    // Simulate SPA route change removing <video> from DOM before dispose
    video.isConnected = false;

    ctrl.dispose();
    assert.equal(ctx.closed, true, "AudioContext must close when no connected media elements remain bound");
  } finally {
    env.restore();
  }
});

test("Round 4 controller: SPA detach-then-reattach reconnects existing MediaElementAudioSourceNode without double-calling createMediaElementSource", () => {
  const video = createFakeMediaElement({ src: "https://player.example/spa-video.mp4", paused: false });
  const env = installFakeBrowserEnv([video]);

  try {
    const ctrl = new VolPitchTabController();

    // 1. Engage Web Audio DSP (220% volume boost)
    const initial = ctrl.applySettings({ ...cloneDefaultSettings(), volume: 220 });
    assert.equal(env.audioCtxInstances.length, 1);
    const ctx = env.audioCtxInstances[0];
    const masterInput = ctx.gains[0];
    assert.equal(ctx.mediaSources.length, 1);
    const mediaSource = ctx.mediaSources[0];
    assert.equal(mediaSource.connections.has(masterInput), true);
    assert.equal(initial.attachedCount, 1);
    assert.equal(initial.corsDegraded, false);

    // 2. Simulate SPA reparenting (e.g. YouTube theater / mini-player switch): video briefly detaches from DOM
    video.isConnected = false;
    const whileDetached = ctrl.getStatus();
    assert.equal(whileDetached.mediaCount, 0);
    assert.equal(whileDetached.attachedCount, 0);
    assert.equal(
      mediaSource.connections.has(masterInput),
      false,
      "Detached media source must disconnect from masterInput while unmounted",
    );

    // Stray play event while detached must NOT reconnect unmounted node
    video.dispatch("play");
    assert.equal(mediaSource.connections.has(masterInput), false);

    // 3. Video is re-inserted into DOM — must reconnect existing source WITHOUT calling createMediaElementSource again!
    video.isConnected = true;
    const afterReattach = ctrl.getStatus();
    assert.equal(
      ctx.mediaSources.length,
      1,
      "createMediaElementSource must NEVER be called twice for the same HTMLMediaElement",
    );
    assert.equal(
      mediaSource.connections.has(masterInput),
      true,
      "Re-inserted media source must reconnect cleanly to masterInput so audio is never silenced",
    );
    assert.equal(afterReattach.mediaCount, 1);
    assert.equal(afterReattach.attachedCount, 1);
    assert.equal(afterReattach.corsDegraded, false, "Re-attached video must NOT be misflagged as corsDegraded");
    assert.equal(afterReattach.corsDegradedCount, 0);

    // 4. Second detach + synchronous play event right after re-insert also reconnects cleanly
    video.isConnected = false;
    ctrl.getStatus();
    assert.equal(mediaSource.connections.has(masterInput), false);
    video.isConnected = true;
    video.dispatch("play");
    assert.equal(mediaSource.connections.has(masterInput), true);
    assert.equal(ctx.mediaSources.length, 1);

    ctrl.dispose();
  } finally {
    env.restore();
  }
});

test("Round 4 pitch-shifter: FourPhasePitchShifter enforces clamping invariant on out-of-range and non-finite inputs", () => {
  const env = installFakeBrowserEnv([]);
  try {
    const FakeCtx = (globalThis as Record<string, any>).AudioContext;
    const ctx = new FakeCtx();
    const shifter = new FourPhasePitchShifter(ctx);

    shifter.setPitch(99, -200);
    assert.equal(shifter.isActive, true);
    assert.equal(shifter.currentSemitones, 12);
    assert.equal(shifter.currentCents, -50);

    shifter.setPitch(-42.7, 135.4);
    assert.equal(shifter.isActive, true);
    assert.equal(shifter.currentSemitones, -12);
    assert.equal(shifter.currentCents, 50);

    shifter.setPitch(0.4, 24.6);
    assert.equal(shifter.isActive, true);
    assert.equal(shifter.currentSemitones, 0);
    assert.equal(shifter.currentCents, 25);

    shifter.setPitch(Number.NaN, Number.POSITIVE_INFINITY);
    assert.equal(shifter.isActive, false);
    assert.equal(shifter.currentSemitones, 0);
    assert.equal(shifter.currentCents, 0);

    shifter.dispose();
  } finally {
    env.restore();
  }
});

test("Round 2 audit regression: switching a CORS-degraded muted/attenuated element to same-origin restores native volume/muted so Web Audio is never silenced", () => {
  let currentUrl = "https://cdn.third-party.example/ad.mp3";
  const media = createFakeMediaElement({
    src: currentUrl,
    crossOrigin: null,
    volume: 0.9,
    muted: false,
    paused: false,
  });
  media.getAttribute = (name: string) => (name === "src" ? currentUrl : null);
  const env = installFakeBrowserEnv([media], "https://app.example");

  try {
    const ctrl = new VolPitchTabController();

    // 1. User mutes / drops volume to 0% while playing cross-origin audio -> native fallback mutes element
    const whileCors = ctrl.applySettings({ ...cloneDefaultSettings(), volume: 0, muted: true });
    assert.equal(whileCors.corsDegraded, true);
    assert.equal(media.muted, true);
    assert.equal(media.volume, 0);

    // 2. SPA switches element src to a same-origin track & user boosts to 200% unmuted
    currentUrl = "https://app.example/lesson.wav";
    media.src = currentUrl;
    media.currentSrc = currentUrl;
    media.dispatch("loadedmetadata");

    const afterSwap = ctrl.applySettings({ ...cloneDefaultSettings(), volume: 200, muted: false });
    assert.equal(afterSwap.corsDegraded, false);
    assert.equal(afterSwap.attachedCount, 1);
    assert.equal(media.muted, false, "Native muted flag from prior CORS fallback MUST be restored");
    assert.equal(media.volume, 0.9, "Native volume from prior CORS fallback MUST be restored (no silence or double attenuation)");

    ctrl.dispose();
  } finally {
    env.restore();
  }
});

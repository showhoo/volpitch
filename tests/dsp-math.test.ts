import assert from "node:assert/strict";
import test from "node:test";
import {
  AB_MIN_GAP_SEC,
  AUDIO_PARAM_SMOOTH_TAU_SEC,
  PITCH_BASE_DELAY_SEC,
  PITCH_BUFFER_LENGTH,
  PITCH_MAX_DELAY_SEC,
  PITCH_WINDOW_SEC,
  clampCents,
  clampEqGain,
  clampSemitones,
  clampSpeed,
  clampVolume,
  classifyMediaCorsSafety,
  computeMeterLevels,
  computePitchModulation,
  createEmptyAbLoop,
  evaluatePitchTransitionDelayBounds,
  formatTimeSec,
  generatePitchModulationChannels,
  hann4PhaseSum,
  hann4PhaseWeight,
  initAudioParam,
  isLiveMediaDuration,
  isPitchBypass,
  needsWebAudioProcessing,
  reduceAbLoop,
  sanitizeAbLoopAction,
  selectPrimaryMediaIndex,
  semitonesAndCentsToRatio,
  shouldEngageLimiter,
  smoothAudioParam,
  volumePercentToGain,
  type AudioParamLike,
} from "../src/audio/dsp-math.js";
import {
  POLL_RECOVER_COOLDOWN_MS,
  createPollStatusRecoverer,
} from "../src/background/background.js";
import {
  formatVuMeterReadout,
  resolveVolumeDisplay,
} from "../src/shared/platform.js";
import {
  SOUND_PRESETS,
  applyPreset,
  cloneDefaultSettings,
  formatBadgeState,
  isDefaultAudioSettings,
  sanitizeAudioSettings,
} from "../src/shared/presets.js";
import {
  MAX_SAVED_SITES,
  classifyTabNavigationTransition,
  createKeyedSerialQueue,
  createSerialQueue,
  isSupportedPageUrl,
  isTrustedRuntimeSender,
  normalizeHostname,
  parseSiteProfilesMap,
  removeTabFromSessionMap,
  serializeSiteProfilesMap,
} from "../src/shared/storage.js";
import type {
  AbLoopState,
  AudioSettings,
  MediaStatusSnapshot,
  PresetId,
  SiteProfile,
} from "../src/shared/types.js";

test("semitonesAndCentsToRatio computes exact equal-temperament ratios and clamps bounds", () => {
  assert.equal(semitonesAndCentsToRatio(0, 0), 1.0);
  assert.ok(Math.abs(semitonesAndCentsToRatio(12, 0) - 2.0) < 1e-12);
  assert.ok(Math.abs(semitonesAndCentsToRatio(-12, 0) - 0.5) < 1e-12);
  assert.ok(Math.abs(semitonesAndCentsToRatio(7, 0) - Math.pow(2, 7 / 12)) < 1e-12);

  // 432 Hz relative to 440 Hz is approximately -31.766 cents (~ -32 cents)
  const ratio432 = semitonesAndCentsToRatio(0, -32);
  assert.ok(Math.abs(440 * ratio432 - 432) < 0.15);

  // Extreme inputs clamp cleanly to [-12..+12] st and [-50..+50] cents
  assert.equal(semitonesAndCentsToRatio(99, 500), semitonesAndCentsToRatio(12, 50));
  assert.equal(semitonesAndCentsToRatio(-99, -500), semitonesAndCentsToRatio(-12, -50));

  assert.equal(isPitchBypass(0, 0), true);
  assert.equal(isPitchBypass(0, 1), false);
  assert.equal(isPitchBypass(-1, 0), false);
});

test("4-Phase Hann window sums to exact unity gain (1.000) across 1000 phases with zero ripple", () => {
  for (let i = 0; i < 1000; i++) {
    const phi = i / 1000;
    const sum = hann4PhaseSum(phi);
    assert.ok(
      Math.abs(sum - 1.0) < 1e-12,
      `4-phase Hann sum drifted at phi=${phi}: got ${sum}`,
    );
  }

  // Negative & >1 phases wrap seamlessly and still equal 1.0
  for (const phi of [-3.17, -0.5, -0.0001, 1.2345, 7.9999]) {
    assert.ok(Math.abs(hann4PhaseSum(phi) - 1.0) < 1e-12);
  }

  // At branch wrap discontinuity (phi_k = 0), window weight is exact 0 (zero-click wrap)
  assert.equal(hann4PhaseWeight(0, 0), 0);
  assert.ok(hann4PhaseWeight(0.75, 1) < 1e-15);
  assert.ok(hann4PhaseWeight(0.5, 2) < 1e-15);
  assert.ok(hann4PhaseWeight(0.25, 3) < 1e-15);
});

test("generatePitchModulationChannels enforces ramp bounds [0,1), window bounds [0,0.5], and sample-wise unity sum", () => {
  const { ramps, windows } = generatePitchModulationChannels(PITCH_BUFFER_LENGTH);
  assert.equal(ramps.length, 4);
  assert.equal(windows.length, 4);

  for (let k = 0; k < 4; k++) {
    assert.equal(ramps[k]!.length, PITCH_BUFFER_LENGTH);
    assert.equal(windows[k]!.length, PITCH_BUFFER_LENGTH);
  }

  for (let i = 0; i < PITCH_BUFFER_LENGTH; i++) {
    let winSum = 0;
    for (let k = 0; k < 4; k++) {
      const r = ramps[k]![i]!;
      const w = windows[k]![i]!;
      assert.ok(r >= 0 && r < 1, `Ramp out of [0,1) at k=${k}, i=${i}: ${r}`);
      assert.ok(w >= 0 && w <= 0.5 + 1e-7, `Window out of [0,0.5] at k=${k}, i=${i}: ${w}`);
      if (r === 0) {
        assert.equal(w, 0, `Window must equal 0 at exact wrap point k=${k}, i=${i}`);
      }
      winSum += w;
    }
    assert.ok(
      Math.abs(winSum - 1.0) < 1e-6,
      `Sample-wise Float32 window sum drifted at sample ${i}: ${winSum}`,
    );
  }
});

test("computePitchModulation sets bypass, delay slope, and non-negative transition bounds", () => {
  const flat = computePitchModulation(0, 0, 48_000);
  assert.equal(flat.bypass, true);
  assert.equal(flat.direction, "flat");
  assert.equal(flat.playbackRate, 0);
  assert.equal(flat.rampScaleSec, 0);

  const up = computePitchModulation(4, 0, 48_000);
  assert.equal(up.bypass, false);
  assert.equal(up.direction, "up");
  assert.ok(up.delaySlopePerSec < 0);
  assert.ok(Math.abs(up.modFrequencyHz - Math.abs(1 - up.ratio) / PITCH_WINDOW_SEC) < 1e-12);
  assert.equal(up.baseDelaySec, PITCH_BASE_DELAY_SEC + PITCH_WINDOW_SEC);
  assert.equal(up.rampScaleSec, -PITCH_WINDOW_SEC);

  const down = computePitchModulation(-5, -25, 48_000);
  assert.equal(down.bypass, false);
  assert.equal(down.direction, "down");
  assert.ok(down.delaySlopePerSec > 0);
  assert.equal(down.baseDelaySec, PITCH_BASE_DELAY_SEC);
  assert.equal(down.rampScaleSec, PITCH_WINDOW_SEC);

  // Verify UP <-> DOWN transition never produces negative or out-of-window delay
  for (let aStep = 0; aStep <= 20; aStep++) {
    const alpha = aStep / 20;
    const base = (1 - alpha) * up.baseDelaySec + alpha * down.baseDelaySec;
    const scale = (1 - alpha) * up.rampScaleSec + alpha * down.rampScaleSec;
    for (const rampVal of [0, 0.25, 0.5, 0.75, 0.9999]) {
      const delay = base + scale * rampVal;
      assert.ok(
        delay >= PITCH_BASE_DELAY_SEC - 1e-12 &&
          delay <= PITCH_BASE_DELAY_SEC + PITCH_WINDOW_SEC + 1e-12,
        `Transition delay out of safe bounds: ${delay}`,
      );
    }
  }
});

test("Volume, speed, semitone, cents, EQ clamping and meter levels handle edge cases", () => {
  assert.equal(clampVolume(-50), 0);
  assert.equal(clampVolume(650), 600);
  assert.equal(clampVolume(Number.NaN), 100);
  assert.equal(volumePercentToGain(300, false), 3.0);
  assert.equal(volumePercentToGain(300, true), 0);

  assert.equal(clampSemitones(19), 12);
  assert.equal(clampSemitones(-19), -12);
  assert.equal(clampCents(120), 50);
  assert.equal(clampCents(-120), -50);

  assert.equal(clampSpeed(0.1), 0.25);
  assert.equal(clampSpeed(9.5), 4.0);
  assert.equal(clampSpeed(1.254), 1.25);

  assert.equal(clampEqGain(20), 12);
  assert.equal(clampEqGain(-20), -12);
  assert.equal(clampEqGain(3.3), 3.5);

  const silent = computeMeterLevels(new Float32Array(256));
  assert.equal(silent.active, false);
  assert.equal(silent.clipping, false);
  assert.equal(silent.db, -60);

  const sine = new Float32Array(256);
  for (let i = 0; i < sine.length; i++) {
    sine[i] = Math.sin((2 * Math.PI * i) / 32);
  }
  const loud = computeMeterLevels(sine);
  assert.equal(loud.active, true);
  assert.equal(loud.clipping, true);
  assert.ok(Math.abs(loud.rms - Math.SQRT1_2) < 0.02);
  assert.ok(loud.db > -4 && loud.db < -2);
});

test("classifyMediaCorsSafety protects users from cross-origin silent muting", () => {
  assert.deepEqual(
    classifyMediaCorsSafety({ hasSrcObject: true, pageOrigin: "https://meet.example" }),
    { safeForWebAudio: true, kind: "src-object" },
  );
  assert.deepEqual(
    classifyMediaCorsSafety({
      currentSrc: "blob:https://www.youtube.com/abcd-1234",
      pageOrigin: "https://www.youtube.com",
    }),
    { safeForWebAudio: true, kind: "blob-or-data" },
  );
  assert.deepEqual(
    classifyMediaCorsSafety({
      currentSrc: "data:audio/wav;base64,UklGRg==",
      pageOrigin: "https://example.com",
    }),
    { safeForWebAudio: true, kind: "blob-or-data" },
  );
  assert.deepEqual(
    classifyMediaCorsSafety({
      currentSrc: "https://example.com/audio/lesson.mp3",
      pageOrigin: "https://example.com",
    }),
    { safeForWebAudio: true, kind: "same-origin" },
  );
  assert.deepEqual(
    classifyMediaCorsSafety({
      currentSrc: "https://cdn.other.net/track.mp3",
      crossOrigin: "anonymous",
      pageOrigin: "https://example.com",
    }),
    { safeForWebAudio: true, kind: "cors-enabled" },
  );
  assert.deepEqual(
    classifyMediaCorsSafety({
      currentSrc: "https://cdn.other.net/track.mp3",
      crossOrigin: null,
      pageOrigin: "https://example.com",
    }),
    { safeForWebAudio: false, kind: "cross-origin-unverified" },
  );
  assert.deepEqual(
    classifyMediaCorsSafety({
      currentSrc: "",
      src: "",
      pageOrigin: "https://example.com",
    }),
    { safeForWebAudio: false, kind: "no-source" },
  );
});

test("A-B Loop state machine handles marking, clamping, nudging, wrap-around, and formatting", () => {
  let state = createEmptyAbLoop();

  // Set A at 10.0s on 60s track
  let res = reduceAbLoop(state, { kind: "set-a" }, 10.0, 60.0);
  state = res.state;
  assert.equal(state.aTime, 10.0);
  assert.equal(state.bTime, null);
  assert.equal(state.enabled, false);

  // Set B at 18.5s -> enables loop & seeks to A
  res = reduceAbLoop(state, { kind: "set-b" }, 18.5, 60.0);
  state = res.state;
  assert.equal(state.aTime, 10.0);
  assert.equal(state.bTime, 18.5);
  assert.equal(state.enabled, true);
  assert.equal(res.seekTo, 10.0);

  // Tick mid-loop does not seek
  res = reduceAbLoop(state, { kind: "tick" }, 14.0, 60.0);
  assert.equal(res.seekTo, null);
  assert.equal(res.state.loopCount, 0);

  // Tick at/past B wraps back to A and increments loopCount
  res = reduceAbLoop(state, { kind: "tick" }, 18.55, 60.0);
  state = res.state;
  assert.equal(res.seekTo, 10.0);
  assert.equal(state.loopCount, 1);

  // Nudge A and B enforce AB_MIN_GAP_SEC
  res = reduceAbLoop(state, { kind: "nudge-a", deltaSec: 20.0 }, 12.0, 60.0);
  state = res.state;
  assert.equal(state.aTime, 18.5 - AB_MIN_GAP_SEC);

  res = reduceAbLoop(state, { kind: "nudge-b", deltaSec: -5.0 }, 18.3, 60.0);
  state = res.state;
  assert.equal(state.bTime, state.aTime! + AB_MIN_GAP_SEC);

  // Toggle off then clear
  res = reduceAbLoop(state, { kind: "toggle" }, 18.3, 60.0);
  assert.equal(res.state.enabled, false);

  res = reduceAbLoop(res.state, { kind: "clear" }, 18.3, 60.0);
  assert.deepEqual(res.state, createEmptyAbLoop());

  // Set B when A not yet set defaults A = 0
  res = reduceAbLoop(createEmptyAbLoop(), { kind: "set-b" }, 5.0, 60.0);
  assert.equal(res.state.aTime, 0);
  assert.equal(res.state.bTime, 5.0);
  assert.equal(res.state.enabled, true);

  assert.equal(formatTimeSec(null), "--:--");
  assert.equal(formatTimeSec(65.4), "1:05.4");
  assert.equal(formatTimeSec(3661.2), "1:01:01.2");
});

test("Presets, badge visual formatter, and site profile serializer enforce schema & security", () => {
  const presetIds: PresetId[] = ["flat", "voice", "bass", "night", "practice"];
  for (const id of presetIds) {
    const applied = applyPreset(id);
    assert.equal(applied.presetId, id);
    assert.deepEqual(applied.eq, SOUND_PRESETS[id].settings.eq);
  }

  assert.equal(isDefaultAudioSettings(cloneDefaultSettings()), true);
  assert.equal(isDefaultAudioSettings(applyPreset("voice")), false);

  // Sanitize hostile input
  const cleaned = sanitizeAudioSettings({
    volume: 99999,
    muted: "yes",
    semitones: -999,
    cents: Number.POSITIVE_INFINITY,
    speed: -5,
    eq: { bass: 50, mid: -50, treble: Number.NaN },
    presetId: "<script>alert(1)</script>",
  });
  assert.equal(cleaned.volume, 600);
  assert.equal(cleaned.muted, false);
  assert.equal(cleaned.semitones, -12);
  assert.equal(cleaned.cents, 0);
  assert.equal(cleaned.speed, 0.25);
  assert.deepEqual(cleaned.eq, { bass: 12, mid: -12, treble: 0 });
  assert.equal(cleaned.presetId, "custom");

  // Badge formatting priority & colors
  assert.equal(formatBadgeState(cloneDefaultSettings()).text, "");
  assert.deepEqual(formatBadgeState({ ...cloneDefaultSettings(), muted: true }), {
    text: "MUTE",
    color: "#475569",
  });
  assert.deepEqual(
    formatBadgeState(cloneDefaultSettings(), { aTime: 1, bTime: 5, enabled: true, loopCount: 0 }),
    { text: "AB", color: "#D97706" },
  );
  assert.deepEqual(formatBadgeState({ ...cloneDefaultSettings(), semitones: 2 }), {
    text: "+2st",
    color: "#0284C7",
  });
  assert.deepEqual(formatBadgeState({ ...cloneDefaultSettings(), volume: 250 }), {
    text: "250%",
    color: "#D97706",
  });
  assert.deepEqual(formatBadgeState({ ...cloneDefaultSettings(), volume: 150 }), {
    text: "150%",
    color: "#4F46E5",
  });
  assert.deepEqual(formatBadgeState({ ...cloneDefaultSettings(), speed: 1.5 }), {
    text: "1.5x",
    color: "#0284C7",
  });

  // Hostname sanitizer & XSS / prototype pollution defense
  assert.equal(normalizeHostname("https://WWW.YouTube.com/watch?v=123"), "www.youtube.com");
  assert.equal(normalizeHostname("http://127.0.0.1:8080/audio"), "127.0.0.1");
  assert.equal(normalizeHostname("chrome://extensions"), null);
  assert.equal(normalizeHostname("about:debugging"), null);
  assert.equal(normalizeHostname("moz-extension://uuid/popup.html"), null);
  assert.equal(normalizeHostname("file:///C:/test.mp3"), null);
  assert.equal(normalizeHostname("__proto__"), null);
  assert.equal(normalizeHostname("https://bad<script>.example"), null);
  assert.equal(isSupportedPageUrl("https://www.bilibili.com/video/BV1"), true);
  assert.equal(isSupportedPageUrl("chrome://settings"), false);

  // Prototype-pollution & LRU cap
  const rawProfiles = JSON.parse(
    '{"__proto__":{"settings":{"volume":500}},"youtube.com":{"settings":{"volume":220,"semitones":3},"updatedAt":100}}',
  );
  const parsed = parseSiteProfilesMap(rawProfiles);
  assert.equal(Object.getPrototypeOf(parsed), null);
  assert.equal(parsed["youtube.com"]?.settings.volume, 220);
  assert.equal(parsed["youtube.com"]?.settings.semitones, 3);
  assert.equal(({} as Record<string, unknown>).volume, undefined);

  const many: Record<string, SiteProfile> = {};
  for (let i = 0; i < MAX_SAVED_SITES + 25; i++) {
    const h = `site${i}.example.com`;
    many[h] = { hostname: h, settings: cloneDefaultSettings(), updatedAt: i };
  }
  const serialized = serializeSiteProfilesMap(many);
  assert.equal(Object.keys(serialized).length, MAX_SAVED_SITES);
  assert.ok("site274.example.com" in serialized);
  assert.ok(!("site0.example.com" in serialized));
});

test("Round 2 regression: click-free AudioParam smoothing uses cancelAndHoldAtTime + setTargetAtTime with zero direct .value writes", () => {
  const calls: string[] = [];
  let directWrites = 0;
  const mockParamWithHold: AudioParamLike = {
    get value() {
      return 1.0;
    },
    set value(_v: number) {
      directWrites++;
    },
    setValueAtTime(v, t) {
      calls.push(`setValueAtTime(${v},${t})`);
    },
    setTargetAtTime(v, t, tau) {
      calls.push(`setTargetAtTime(${v},${t},${tau})`);
    },
    cancelScheduledValues(t) {
      calls.push(`cancelScheduledValues(${t})`);
    },
    cancelAndHoldAtTime(t) {
      calls.push(`cancelAndHoldAtTime(${t})`);
    },
  } as AudioParamLike;

  initAudioParam(mockParamWithHold, 1, 0);
  smoothAudioParam(mockParamWithHold, 3.0, 2.5);
  assert.equal(directWrites, 0, "Direct .value writes must never occur");
  assert.deepEqual(calls, [
    "setValueAtTime(1,0)",
    "cancelAndHoldAtTime(2.5)",
    `setTargetAtTime(3,2.5,${AUDIO_PARAM_SMOOTH_TAU_SEC})`,
  ]);

  // Fallback runtime without cancelAndHoldAtTime
  const fallbackCalls: string[] = [];
  const mockFallback: AudioParamLike = {
    value: 1.5,
    setValueAtTime(v, t) {
      fallbackCalls.push(`setValueAtTime(${v},${t})`);
    },
    setTargetAtTime(v, t, tau) {
      fallbackCalls.push(`setTargetAtTime(${v},${t},${tau})`);
    },
    cancelScheduledValues(t) {
      fallbackCalls.push(`cancelScheduledValues(${t})`);
    },
  };
  smoothAudioParam(mockFallback, 0, 4.0, 0.015);
  assert.deepEqual(fallbackCalls, [
    "cancelScheduledValues(4)",
    "setValueAtTime(1.5,4)",
    "setTargetAtTime(0,4,0.015)",
  ]);
});

test("Round 2 regression: positive <-> negative pitch sign flips stay strictly inside [d0, PITCH_MAX_DELAY_SEC]", () => {
  const pairs: Array<[number, number, number, number]> = [
    [4, 0, -4, 0],
    [-4, 0, 4, 0],
    [12, 50, -12, -50],
    [-12, -50, 12, 50],
    [0, 0, 12, 0],
    [0, 0, -12, 0],
    [1, 10, -1, -10],
  ];

  for (const [s1, c1, s2, c2] of pairs) {
    const { minDelaySec, maxDelaySec } = evaluatePitchTransitionDelayBounds(s1, c1, s2, c2, 50);
    assert.ok(
      minDelaySec >= PITCH_BASE_DELAY_SEC - 1e-12,
      `Sign flip (${s1}st/${c1}c -> ${s2}st/${c2}c) dipped below base delay: ${minDelaySec}`,
    );
    assert.ok(
      maxDelaySec <= PITCH_MAX_DELAY_SEC,
      `Sign flip (${s1}st/${c1}c -> ${s2}st/${c2}c) exceeded maxDelayTime: ${maxDelaySec}`,
    );
  }
});

test("Round 2 regression: live streams (Infinity duration) cleanly disable A-B loop and sanitize actions", () => {
  assert.equal(isLiveMediaDuration(Number.POSITIVE_INFINITY), true);
  assert.equal(isLiveMediaDuration(120), false);
  assert.equal(isLiveMediaDuration(Number.NaN), false);

  const activeLoop = { aTime: 2, bTime: 10, enabled: true, loopCount: 3 };
  for (const action of [
    { kind: "set-a" as const },
    { kind: "set-b" as const },
    { kind: "toggle" as const },
    { kind: "nudge-a" as const, deltaSec: 0.5 },
    { kind: "nudge-b" as const, deltaSec: -0.5 },
    { kind: "tick" as const },
  ]) {
    const res = reduceAbLoop(activeLoop, action, 50, Number.POSITIVE_INFINITY);
    assert.deepEqual(res.state, createEmptyAbLoop());
    assert.equal(res.seekTo, null);
  }

  assert.equal(sanitizeAbLoopAction({ kind: "evil-action" }), null);
  assert.deepEqual(sanitizeAbLoopAction({ kind: "nudge-a", deltaSec: 999 }), {
    kind: "nudge-a",
    deltaSec: 10,
  });
});

test("Round 2 regression: selectPrimaryMediaIndex prefers playing unmuted media over muted background videos", () => {
  const idx = selectPrimaryMediaIndex([
    // Background muted autoplay promo banner
    { paused: false, ended: false, muted: true, volume: 1, readyState: 4, duration: 30, areaPx: 300000 },
    // User's active unmuted video
    { paused: false, ended: false, muted: false, volume: 0.8, readyState: 4, duration: 600, areaPx: 900000 },
    // Paused video further down page
    { paused: true, ended: false, muted: false, volume: 1, readyState: 4, duration: 3600, areaPx: 500000 },
  ]);
  assert.equal(idx, 1);

  // When all paused, choose unmuted loaded video with longest duration
  const pausedIdx = selectPrimaryMediaIndex([
    { paused: true, ended: false, muted: true, volume: 0, readyState: 4, duration: 900 },
    { paused: true, ended: false, muted: false, volume: 1, readyState: 4, duration: 120 },
    { paused: true, ended: false, muted: false, volume: 1, readyState: 4, duration: 2400 },
  ]);
  assert.equal(pausedIdx, 2);

  assert.equal(selectPrimaryMediaIndex([]), -1);
});

test("Round 2 regression: classifyMediaCorsSafety inspects <source> child URLs safely", () => {
  assert.deepEqual(
    classifyMediaCorsSafety({
      currentSrc: "",
      src: "",
      sourceChildUrls: ["https://cdn.other-host.example/audio.mp3"],
      crossOrigin: null,
      pageOrigin: "https://app.example",
    }),
    { safeForWebAudio: false, kind: "cross-origin-unverified" },
  );

  assert.deepEqual(
    classifyMediaCorsSafety({
      currentSrc: "",
      src: "",
      sourceChildUrls: ["https://cdn.other-host.example/audio.mp3"],
      crossOrigin: "",
      pageOrigin: "https://app.example",
    }),
    { safeForWebAudio: true, kind: "cors-enabled" },
  );

  assert.deepEqual(
    classifyMediaCorsSafety({
      currentSrc: "",
      src: "",
      sourceChildUrls: ["/media/lesson.mp3"],
      crossOrigin: null,
      pageOrigin: "https://app.example",
    }),
    { safeForWebAudio: true, kind: "same-origin" },
  );
});

test("Round 2 regression: background tab cleanup, SPA vs cross-origin transitions, and strict sender verification", () => {
  const map = {
    "11": { settings: cloneDefaultSettings(), abLoop: createEmptyAbLoop(), hostname: "youtube.com", updatedAt: 1 },
    "22": { settings: cloneDefaultSettings(), abLoop: createEmptyAbLoop(), hostname: "bilibili.com", updatedAt: 2 },
  };
  const afterClose = removeTabFromSessionMap(map, 11);
  assert.equal("11" in afterClose, false);
  assert.equal("22" in afterClose, true);
  assert.equal("11" in map, true, "Original session map must not be mutated");

  assert.equal(
    classifyTabNavigationTransition({
      previousHostname: "youtube.com",
      newHostname: "example.com",
      hasRememberedProfile: false,
      hasActiveSession: true,
    }),
    "clear-stale",
  );
  assert.equal(
    classifyTabNavigationTransition({
      previousHostname: "www.youtube.com",
      newHostname: "www.youtube.com",
      hasRememberedProfile: false,
      hasActiveSession: true,
    }),
    "reapply-session",
  );
  assert.equal(
    classifyTabNavigationTransition({
      previousHostname: "example.com",
      newHostname: "music.youtube.com",
      hasRememberedProfile: true,
      hasActiveSession: false,
    }),
    "apply-profile",
  );
  assert.equal(
    classifyTabNavigationTransition({
      previousHostname: null,
      newHostname: "news.example.com",
      hasRememberedProfile: false,
      hasActiveSession: false,
    }),
    "noop",
  );

  // Strict runtime sender validation
  assert.equal(
    isTrustedRuntimeSender({ id: "volpitch-ext-id", url: "chrome-extension://volpitch-ext-id/popup.html" }, "volpitch-ext-id", true),
    true,
  );
  assert.equal(
    isTrustedRuntimeSender({ id: "volpitch-ext-id", url: "moz-extension://uuid/popup.html" }, "volpitch-ext-id", true),
    true,
  );
  assert.equal(
    isTrustedRuntimeSender({ id: "other-ext-id", url: "chrome-extension://other-ext-id/popup.html" }, "volpitch-ext-id", true),
    false,
  );
  assert.equal(
    isTrustedRuntimeSender({ id: "volpitch-ext-id", url: "https://untrusted.example/page" }, "volpitch-ext-id", true),
    false,
  );
  assert.equal(isTrustedRuntimeSender(null, "volpitch-ext-id", true), false);
});

test("Round 3 regression: needsWebAudioProcessing and shouldEngageLimiter enforce lazy zero-hijack & bit-transparent flat bypass", () => {
  const flat = cloneDefaultSettings();
  assert.equal(needsWebAudioProcessing(flat), false);
  assert.equal(shouldEngageLimiter(flat), false);

  // Pure playback speed uses native playbackRate and does NOT require Web Audio hijack
  assert.equal(needsWebAudioProcessing({ ...flat, speed: 1.5 }), false);
  assert.equal(needsWebAudioProcessing({ ...flat, speed: 0.75 }), false);
  assert.equal(shouldEngageLimiter({ ...flat, speed: 1.5 }), false);

  // Each Web Audio DSP control flips needsWebAudioProcessing to true
  assert.equal(needsWebAudioProcessing({ ...flat, volume: 200 }), true);
  assert.equal(needsWebAudioProcessing({ ...flat, volume: 50 }), true);
  assert.equal(needsWebAudioProcessing({ ...flat, muted: true }), true);
  assert.equal(needsWebAudioProcessing({ ...flat, semitones: -2 }), true);
  assert.equal(needsWebAudioProcessing({ ...flat, cents: 15 }), true);
  assert.equal(needsWebAudioProcessing({ ...flat, eq: { bass: 3, mid: 0, treble: 0 } }), true);
  assert.equal(needsWebAudioProcessing({ ...flat, eq: { bass: 0, mid: -2, treble: 0 } }), true);
  assert.equal(needsWebAudioProcessing({ ...flat, eq: { bass: 0, mid: 0, treble: 1.5 } }), true);
  assert.equal(needsWebAudioProcessing({ ...flat, mono: true }), true);

  // Limiter engages ONLY when limiter toggle is ON AND boosting volume > 100% or positive EQ
  assert.equal(shouldEngageLimiter({ ...flat, volume: 200, limiter: true }), true);
  assert.equal(shouldEngageLimiter({ ...flat, volume: 200, limiter: false }), false);
  assert.equal(shouldEngageLimiter({ ...flat, volume: 80, limiter: true }), false);
  assert.equal(shouldEngageLimiter({ ...flat, volume: 250, muted: true, limiter: true }), false);
  assert.equal(
    shouldEngageLimiter({ ...flat, eq: { bass: 4, mid: 0, treble: 0 }, limiter: true }),
    true,
  );
  assert.equal(
    shouldEngageLimiter({ ...flat, eq: { bass: -4, mid: -2, treble: 0 }, limiter: true }),
    false,
  );
  assert.equal(
    shouldEngageLimiter({ ...flat, eq: { bass: 0, mid: 3, treble: 0 }, limiter: false }),
    false,
  );
});

test("Round 3 regression: A-B Loop auto-swaps when B < A and never inverts A >= B on boundary nudges", () => {
  // User sets A at 30s, then seeks back to 10s and clicks Set B -> auto-swaps to A=10s, B=30s
  let state = createEmptyAbLoop();
  state = reduceAbLoop(state, { kind: "set-a" }, 30.0, 120.0).state;
  assert.equal(state.aTime, 30.0);

  const swapped = reduceAbLoop(state, { kind: "set-b" }, 10.0, 120.0);
  assert.equal(swapped.state.aTime, 10.0);
  assert.equal(swapped.state.bTime, 30.0);
  assert.equal(swapped.state.enabled, true);
  assert.equal(swapped.seekTo, 10.0);

  // Tight auto-swap when B is only 0.1s before A -> enforces >= AB_MIN_GAP_SEC (>= 0.2s)
  const tight = reduceAbLoop(
    { aTime: 30.0, bTime: null, enabled: false, loopCount: 0 },
    { kind: "set-b" },
    29.9,
    120.0,
  );
  assert.equal(tight.state.enabled, true);
  assert.ok(tight.state.aTime !== null && tight.state.bTime !== null);
  assert.ok(tight.state.bTime! - tight.state.aTime! >= 0.2);
  assert.equal(tight.state.bTime, 30.0);
  assert.equal(tight.state.aTime, 30.0 - AB_MIN_GAP_SEC);

  // Auto-swap right near start of track (A=0.1s, Set B at 0.0s -> A=0.0, B=0.25s)
  const nearStart = reduceAbLoop(
    { aTime: 0.1, bTime: null, enabled: false, loopCount: 0 },
    { kind: "set-b" },
    0.0,
    120.0,
  );
  assert.equal(nearStart.state.aTime, 0);
  assert.equal(nearStart.state.bTime, AB_MIN_GAP_SEC);
  assert.equal(nearStart.state.enabled, true);

  // Nudging A up or B down across repeated extremes never inverts A >= B
  let boundaryState: AbLoopState = { aTime: 9.0, bTime: 9.5, enabled: true, loopCount: 0 };
  for (let i = 0; i < 5; i++) {
    boundaryState = reduceAbLoop(boundaryState, { kind: "nudge-a", deltaSec: 5.0 }, 9.2, 10.0).state;
    assert.ok(boundaryState.aTime! < boundaryState.bTime!, "nudge-a must never invert A >= B");
    boundaryState = reduceAbLoop(boundaryState, { kind: "nudge-b", deltaSec: -5.0 }, 9.2, 10.0).state;
    assert.ok(boundaryState.aTime! < boundaryState.bTime!, "nudge-b must never invert A >= B");
    assert.ok(
      boundaryState.bTime! - boundaryState.aTime! >= AB_MIN_GAP_SEC - 1e-6,
      "minimum gap must be preserved",
    );
  }
});

test("Round 3 regression: serial and keyed queues prevent concurrent storage/tab race conditions and prune idle keys", async () => {
  const serial = createSerialQueue();
  const order: string[] = [];

  const p1 = serial.enqueue(async () => {
    await new Promise((r) => setTimeout(r, 35));
    order.push("first");
    return 1;
  });
  const p2 = serial.enqueue(async () => {
    order.push("error");
    throw new Error("simulated transient failure");
  });
  const p3 = serial.enqueue(async () => {
    order.push("third");
    return 3;
  });

  assert.equal(await p1, 1);
  await assert.rejects(p2, /simulated transient failure/);
  assert.equal(await p3, 3);
  assert.deepEqual(order, ["first", "error", "third"]);

  // Keyed queue serializes rapid shortcut steps per tab without losing increments and prunes closed keys
  const keyed = createKeyedSerialQueue<number>();
  let tabVol = 100;
  const rapidPresses = [1, 2, 3].map((step) =>
    keyed.enqueue(42, async () => {
      const read = tabVol;
      await new Promise((r) => setTimeout(r, step === 1 ? 25 : 5));
      tabVol = read + 25;
      return tabVol;
    }),
  );
  const results = await Promise.all(rapidPresses);
  assert.deepEqual(results, [125, 150, 175]);
  assert.equal(tabVol, 175);
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(keyed.activeKeyCount, 0, "Drained tab keys must be pruned to prevent memory leaks");
});

test("Round 4 regression: formatVuMeterReadout distinguishes clip, active dB, direct passthrough, standby, and silent in EN & zh-CN", () => {
  const baseMeter = { rms: 0, peak: 0, db: -60, clipping: false, active: false };

  // 1. Clipping takes top priority
  assert.deepEqual(
    formatVuMeterReadout(
      {
        meter: { rms: 0.92, peak: 0.99, db: -0.7, clipping: true, active: true },
        playing: true,
        audioContextState: "running",
        corsDegraded: false,
      },
      "en",
    ),
    { mode: "clip", text: "CLIP", clip: true },
  );
  assert.deepEqual(
    formatVuMeterReadout(
      {
        meter: { rms: 0.92, peak: 0.99, db: -0.7, clipping: true, active: true },
        playing: true,
        audioContextState: "running",
        corsDegraded: false,
      },
      "zh-CN",
    ),
    { mode: "clip", text: "削波", clip: true },
  );

  // 2. Active Web Audio meter shows dB
  assert.deepEqual(
    formatVuMeterReadout(
      {
        meter: { rms: 0.25, peak: 0.4, db: -12.0, clipping: false, active: true },
        playing: true,
        audioContextState: "running",
        corsDegraded: false,
      },
      "en",
    ),
    { mode: "active", text: "-12.0 dB", clip: false },
  );

  // 3. Playing in lazy zero-hijack passthrough -> Direct / 直通 (NEVER Silent!)
  assert.deepEqual(
    formatVuMeterReadout(
      {
        meter: baseMeter,
        playing: true,
        audioContextState: "uninitialized",
        corsDegraded: false,
      },
      "en",
    ),
    { mode: "direct", text: "Direct", clip: false },
  );
  assert.deepEqual(
    formatVuMeterReadout(
      {
        meter: baseMeter,
        playing: true,
        audioContextState: "uninitialized",
        corsDegraded: false,
      },
      "zh-CN",
    ),
    { mode: "direct", text: "直通", clip: false },
  );

  // 4. Playing in CORS-degraded tab -> Direct / 直通
  assert.deepEqual(
    formatVuMeterReadout(
      {
        meter: baseMeter,
        playing: true,
        audioContextState: "running",
        corsDegraded: true,
      },
      "en",
    ),
    { mode: "direct", text: "Direct", clip: false },
  );

  // 5. Playing while AudioContext suspended -> Standby / 待激活
  assert.deepEqual(
    formatVuMeterReadout(
      {
        meter: baseMeter,
        playing: true,
        audioContextState: "suspended",
        corsDegraded: false,
      },
      "en",
    ),
    { mode: "standby", text: "Standby", clip: false },
  );
  assert.deepEqual(
    formatVuMeterReadout(
      {
        meter: baseMeter,
        playing: true,
        audioContextState: "suspended",
        corsDegraded: false,
      },
      "zh-CN",
    ),
    { mode: "standby", text: "待激活", clip: false },
  );

  // 6. Paused / truly silent -> Silent / 静音
  assert.deepEqual(
    formatVuMeterReadout(
      {
        meter: baseMeter,
        playing: false,
        audioContextState: "uninitialized",
        corsDegraded: false,
      },
      "en",
    ),
    { mode: "idle", text: "Silent", clip: false },
  );
  assert.deepEqual(
    formatVuMeterReadout(
      {
        meter: baseMeter,
        playing: true,
        audioContextState: "running",
        corsDegraded: false,
      },
      "zh-CN",
    ),
    { mode: "idle", text: "静音", clip: false },
  );
});

test("Round 4 regression: resolveVolumeDisplay honestly caps slider range and readout to 100% when CORS-degraded", () => {
  assert.deepEqual(resolveVolumeDisplay(600, false, true), {
    sliderMax: "100",
    effectiveVolume: 100,
    boost: "normal",
    isMutedVisual: false,
  });
  assert.deepEqual(resolveVolumeDisplay(65, false, true), {
    sliderMax: "100",
    effectiveVolume: 65,
    boost: "normal",
    isMutedVisual: false,
  });
  assert.deepEqual(resolveVolumeDisplay(0, false, true), {
    sliderMax: "100",
    effectiveVolume: 0,
    boost: "normal",
    isMutedVisual: true,
  });
  assert.deepEqual(resolveVolumeDisplay(350, false, false), {
    sliderMax: "600",
    effectiveVolume: 350,
    boost: "high",
    isMutedVisual: false,
  });
  assert.deepEqual(resolveVolumeDisplay(150, true, false), {
    sliderMax: "600",
    effectiveVolume: 150,
    boost: "normal",
    isMutedVisual: true,
  });
});

test("Round 4 regression: VOLPITCH_BG_POLL_STATUS recoverer re-injects and restores settings after tab reload with cooldown guard", async () => {
  const queue = createKeyedSerialQueue<number>();
  let clockMs = 10_000;
  let controllerAlive = false;
  let injectShouldSucceed = true;
  let injectCalls = 0;
  let clearedStaleCount = 0;
  const appliedHistory: Array<{ tabId: number; settings: AudioSettings; url?: string }> = [];

  let currentTabUrl = "https://www.youtube.com/watch?v=abc";
  let storedEntry: {
    settings: AudioSettings;
    abLoop: AbLoopState;
    hostname: string | null;
    updatedAt: number;
  } | null = {
    settings: { ...cloneDefaultSettings(), volume: 240, semitones: 2 },
    abLoop: createEmptyAbLoop(),
    hostname: "www.youtube.com",
    updatedAt: 1,
  };
  let siteProfiles: Record<string, { settings: AudioSettings }> = {};

  const makeLiveStatus = (attached: number, ctxState: string): MediaStatusSnapshot => ({
    mediaCount: 1,
    attachedCount: attached,
    corsDegradedCount: 0,
    corsDegraded: false,
    playing: true,
    isLiveStream: false,
    currentTime: 12.5,
    duration: 180,
    audioContextState: ctxState,
    pitchActive: attached > 0,
    abLoop: createEmptyAbLoop(),
    meter: { rms: 0, peak: 0, db: -60, clipping: false, active: false },
  });

  const recoverer = createPollStatusRecoverer({
    sendGetStatus: async () =>
      controllerAlive ? { ok: true, data: makeLiveStatus(0, "uninitialized") } : null,
    getTab: async (tabId) => ({ id: tabId, url: currentTabUrl }),
    hasHostAccess: async () => true,
    ensureInjected: async () => {
      injectCalls += 1;
      if (!injectShouldSucceed) return false;
      controllerAlive = true;
      return true;
    },
    getStoredEntry: async () => storedEntry,
    getProfile: async (host) => siteProfiles[host] ?? null,
    applySettings: async (tabId, settings, tabUrl) => {
      appliedHistory.push({ tabId, settings, url: tabUrl });
      return { settings, status: makeLiveStatus(1, "running") };
    },
    clearStaleSession: async () => {
      clearedStaleCount += 1;
      storedEntry = null;
    },
    enqueueTab: (tabId, task) => queue.enqueue(tabId, task),
    now: () => clockMs,
  });

  // 1. Simulated tab reload while popup stays open -> recovers controller & re-applies 240% / +2st!
  const recovered = await recoverer.pollStatus(7);
  assert.equal(injectCalls, 1);
  assert.equal(appliedHistory.length, 1);
  assert.equal(appliedHistory[0]!.settings.volume, 240);
  assert.equal(appliedHistory[0]!.settings.semitones, 2);
  assert.equal(recovered.mediaCount, 1);
  assert.equal(recovered.attachedCount, 1);
  assert.equal(recovered.audioContextState, "running");

  // 2. Subsequent poll hits fast path without re-injecting and clears cooldown
  const fastPoll = await recoverer.pollStatus(7);
  assert.equal(injectCalls, 1);
  assert.equal(fastPoll.mediaCount, 1);

  // 3. Simulated mid-navigation failure respects 1500ms per-tab cooldown (no spin-loop!)
  controllerAlive = false;
  injectShouldSucceed = false;
  const failedAttempt = await recoverer.pollStatus(7);
  assert.equal(injectCalls, 2);
  assert.equal(failedAttempt.mediaCount, 0);

  clockMs += 200; // within 1500ms cooldown
  const throttled = await recoverer.pollStatus(7);
  assert.equal(injectCalls, 2, "Poll within cooldown must NOT retry injection");
  assert.equal(throttled.mediaCount, 0);

  // 4. After cooldown elapses, cross-origin navigation to remembered site applies site profile
  clockMs += POLL_RECOVER_COOLDOWN_MS;
  injectShouldSucceed = true;
  currentTabUrl = "https://music.example.com/track/9";
  siteProfiles = {
    "music.example.com": { settings: { ...cloneDefaultSettings(), volume: 180 } },
  };
  const profileRecovered = await recoverer.pollStatus(7);
  assert.equal(injectCalls, 3);
  assert.equal(appliedHistory.length, 2);
  assert.equal(appliedHistory[1]!.settings.volume, 180);
  assert.equal(profileRecovered.mediaCount, 1);

  // 5. Cross-origin navigation to unremembered site clears stale session & returns live lazy status
  await recoverer.pollStatus(7); // fast-path clears cooldown
  controllerAlive = false;
  currentTabUrl = "https://unremembered.example.org/video";
  siteProfiles = {};
  const staleCleared = await recoverer.pollStatus(7);
  assert.equal(clearedStaleCount, 1);
  assert.equal(appliedHistory.length, 2, "Flat unremembered page must NOT force applySettings");
  assert.equal(staleCleared.mediaCount, 1);
  assert.equal(staleCleared.audioContextState, "uninitialized");

  // 6. clearTab clears cooldown state cleanly
  recoverer.clearTab(7);
});

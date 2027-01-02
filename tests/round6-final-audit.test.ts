import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { createEmptyAbLoop } from "../src/audio/dsp-math.js";
import {
  applySettingsToTab,
  handleBgRuntimeMessage,
  handleCommand,
  handleGetTabState,
  hasHostAccessForUrl,
} from "../src/background/background.js";
import { cloneDefaultSettings } from "../src/shared/presets.js";
import { getSiteProfile, saveSiteProfile } from "../src/shared/storage.js";
import type {
  AudioSettings,
  MediaStatusSnapshot,
  RuntimeMessage,
  RuntimeResponse,
  TabFullStatePayload,
} from "../src/shared/types.js";

/* eslint-disable @typescript-eslint/no-explicit-any */

interface Deferred<T = void> {
  promise: Promise<T>;
  resolve: (value: T | PromiseLike<T>) => void;
  reject: (reason?: unknown) => void;
}

function createDeferred<T = void>(): Deferred<T> {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeStatus(overrides: Partial<MediaStatusSnapshot> = {}): MediaStatusSnapshot {
  return {
    mediaCount: 1,
    attachedCount: 1,
    corsDegradedCount: 0,
    corsDegraded: false,
    playing: true,
    isLiveStream: false,
    currentTime: 12,
    duration: 120,
    audioContextState: "running",
    pitchActive: false,
    abLoop: createEmptyAbLoop(),
    meter: { rms: 0.2, peak: 0.4, db: -14, clipping: false, active: true },
    ...overrides,
  };
}

interface MockTab {
  id: number;
  url: string;
  title?: string;
  active?: boolean;
  audible?: boolean;
  mutedInfo?: { muted: boolean };
}

interface MockExtHarness {
  tabs: Map<number, MockTab>;
  sessionStore: Record<string, unknown>;
  localStore: Record<string, unknown>;
  badgeTextByTab: Map<number, string>;
  badgeColorByTab: Map<number, string>;
  badgeHistory: Array<{ tabId: number; text: string }>;
  appliedSettingsLog: Array<{ tabId: number; settings: AudioSettings }>;
  messageLog: Array<{ tabId: number; type: string }>;
  permissionQueries: string[][];
  injectedTabs: Set<number>;
  hostAccessAllowed: boolean;
  injectionShouldFail: boolean;
  applyMessageShouldFail: boolean;
  abActionShouldFail: boolean;
  onSendMessage?: (
    tabId: number,
    message: RuntimeMessage,
    defaultHandler: () => Promise<RuntimeResponse | null>,
  ) => Promise<RuntimeResponse | null>;
  permissionsContainsOverride?: (query: { origins: string[] }) => Promise<boolean> | boolean;
  restore: () => void;
}

function installMockExtensionEnv(initialTabs: MockTab[] = []): MockExtHarness {
  const g = globalThis as Record<string, any>;
  const prevBrowser = g.browser;
  const prevChrome = g.chrome;

  const tabs = new Map<number, MockTab>();
  for (const t of initialTabs) {
    tabs.set(t.id, { ...t });
  }

  const sessionStore: Record<string, unknown> = {};
  const localStore: Record<string, unknown> = {};
  const badgeTextByTab = new Map<number, string>();
  const badgeColorByTab = new Map<number, string>();
  const badgeHistory: Array<{ tabId: number; text: string }> = [];
  const appliedSettingsLog: Array<{ tabId: number; settings: AudioSettings }> = [];
  const messageLog: Array<{ tabId: number; type: string }> = [];
  const permissionQueries: string[][] = [];
  const injectedTabs = new Set<number>();

  const harness: MockExtHarness = {
    tabs,
    sessionStore,
    localStore,
    badgeTextByTab,
    badgeColorByTab,
    badgeHistory,
    appliedSettingsLog,
    messageLog,
    permissionQueries,
    injectedTabs,
    hostAccessAllowed: true,
    injectionShouldFail: false,
    applyMessageShouldFail: false,
    abActionShouldFail: false,
    restore: () => {
      if (prevBrowser === undefined) delete g.browser;
      else g.browser = prevBrowser;
      if (prevChrome === undefined) delete g.chrome;
      else g.chrome = prevChrome;
    },
  };

  const defaultSendMessage = async (
    tabId: number,
    message: RuntimeMessage,
  ): Promise<RuntimeResponse | null> => {
    messageLog.push({ tabId, type: message.type });
    if (!injectedTabs.has(tabId)) {
      throw new Error("Receiving end does not exist");
    }
    switch (message.type) {
      case "VOLPITCH_PING":
        return { ok: true };
      case "VOLPITCH_APPLY_SETTINGS":
        if (harness.applyMessageShouldFail) {
          return { ok: false, error: "Controller detached" };
        }
        appliedSettingsLog.push({
          tabId,
          settings: structuredClone(message.settings),
        });
        return { ok: true, data: makeStatus() };
      case "VOLPITCH_GET_STATUS":
        return { ok: true, data: makeStatus() };
      case "VOLPITCH_RESET":
        return { ok: true, data: makeStatus({ attachedCount: 0, audioContextState: "uninitialized" }) };
      case "VOLPITCH_AB_ACTION":
        if (harness.abActionShouldFail) {
          return { ok: false, error: "AB action failed" };
        }
        return {
          ok: true,
          data: makeStatus({
            abLoop: { aTime: 10, bTime: 20, enabled: true, loopCount: 0 },
          }),
        };
      default:
        return { ok: true };
    }
  };

  const mockBrowser = {
    runtime: { id: "volpitch-test-ext" },
    storage: {
      session: {
        async get(key: string) {
          return { [key]: structuredClone(sessionStore[key]) };
        },
        async set(obj: Record<string, unknown>) {
          for (const [k, v] of Object.entries(obj)) {
            sessionStore[k] = structuredClone(v);
          }
        },
      },
      local: {
        async get(key: string) {
          return { [key]: structuredClone(localStore[key]) };
        },
        async set(obj: Record<string, unknown>) {
          for (const [k, v] of Object.entries(obj)) {
            localStore[k] = structuredClone(v);
          }
        },
      },
    },
    permissions: {
      async contains(query: { origins: string[] }) {
        permissionQueries.push([...query.origins]);
        if (harness.permissionsContainsOverride) {
          return harness.permissionsContainsOverride(query);
        }
        return harness.hostAccessAllowed;
      },
    },
    action: {
      async setBadgeText(details: { tabId: number; text: string }) {
        badgeTextByTab.set(details.tabId, details.text);
        badgeHistory.push({ tabId: details.tabId, text: details.text });
      },
      async setBadgeBackgroundColor(details: { tabId: number; color: string }) {
        badgeColorByTab.set(details.tabId, details.color);
      },
      async setBadgeTextColor() {
        // noop
      },
    },
    scripting: {
      async executeScript(details: { target: { tabId: number }; files: string[] }) {
        if (harness.injectionShouldFail) {
          throw new Error("Missing host permission for the tab");
        }
        injectedTabs.add(details.target.tabId);
        return [];
      },
    },
    tabs: {
      async get(tabId: number) {
        const found = tabs.get(tabId);
        if (!found) throw new Error(`No tab with id ${tabId}`);
        return { ...found };
      },
      async query(queryInfo: { active?: boolean }) {
        const list = Array.from(tabs.values());
        if (queryInfo.active) {
          return list.filter((t) => t.active).map((t) => ({ ...t }));
        }
        return list.map((t) => ({ ...t }));
      },
      async sendMessage(tabId: number, message: RuntimeMessage) {
        if (harness.onSendMessage) {
          return harness.onSendMessage(tabId, message, () => defaultSendMessage(tabId, message));
        }
        return defaultSendMessage(tabId, message);
      },
      async update(tabId: number, patch: Record<string, unknown>) {
        const existing = tabs.get(tabId);
        if (!existing) throw new Error(`No tab with id ${tabId}`);
        if (typeof patch.active === "boolean") existing.active = patch.active;
        if (typeof patch.muted === "boolean") existing.mutedInfo = { muted: patch.muted };
        return { ...existing };
      },
    },
  };

  g.browser = mockBrowser;
  delete g.chrome;
  return harness;
}

// ============================================================================
// Bug 1: handleGetTabState strictly serialized on tabMutationQueue
// ============================================================================

test("Round 6 Bug 1: handleGetTabState waits for in-flight volume-up shortcut on tabMutationQueue and never overwrites it", async () => {
  const env = installMockExtensionEnv([
    { id: 101, url: "https://music.example.com/track", title: "Track", active: true, audible: true },
  ]);
  try {
    env.injectedTabs.add(101);
    const shortcutApplyEntered = createDeferred<void>();
    const releaseShortcutApply = createDeferred<void>();
    let firstApplyIntercepted = false;

    env.onSendMessage = async (tabId, message, defaultHandler) => {
      if (tabId === 101 && message.type === "VOLPITCH_APPLY_SETTINGS" && !firstApplyIntercepted) {
        firstApplyIntercepted = true;
        shortcutApplyEntered.resolve();
        await releaseShortcutApply.promise;
      }
      return defaultHandler();
    };

    // 1. Trigger Alt+Shift+Up shortcut (100% -> 125%) and wait until it is mid-flight inside tabMutationQueue.
    const shortcutPromise = handleCommand("volume-up");
    await shortcutApplyEntered.promise;

    // 2. Immediately open popup while shortcut has NOT finished saving sessionMap yet.
    const popupPromise = handleGetTabState(101);

    // Give microtasks a turn to prove handleGetTabState is queued behind the shortcut
    // and has NOT sent a stale VOLPITCH_GET_STATUS or stale 100% VOLPITCH_APPLY_SETTINGS.
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(
      env.messageLog.filter((m) => m.type === "VOLPITCH_GET_STATUS").length,
      0,
      "handleGetTabState must stay queued until in-flight shortcut completes",
    );
    assert.equal(
      env.appliedSettingsLog.length,
      0,
      "No stale settings may be applied while shortcut holds the per-tab queue",
    );

    // 3. Release the shortcut and await both.
    releaseShortcutApply.resolve();
    const [, popupState] = await Promise.all([shortcutPromise, popupPromise]);

    assert.equal(
      popupState.settings.volume,
      125,
      "Popup hydration must observe the shortcut's 125% volume instead of stale 100%",
    );
    assert.equal(
      env.appliedSettingsLog[env.appliedSettingsLog.length - 1]?.settings.volume,
      125,
      "Final settings applied to tab must remain 125% (never clobbered back to 100%)",
    );
    assert.equal(env.badgeTextByTab.get(101), "125%");
    const persisted = env.sessionStore["volpitch_tab_states_v1"] as Record<string, any>;
    assert.equal(persisted?.["101"]?.settings?.volume, 125);
  } finally {
    env.restore();
  }
});

test("Round 6 Bug 1: concurrent VOLPITCH_BG_RESET_TAB and VOLPITCH_BG_GET_TAB_STATE serialize without resurrecting stale boost", async () => {
  const env = installMockExtensionEnv([
    { id: 102, url: "https://video.example.com/watch", title: "Video", active: true, audible: true },
  ]);
  try {
    env.injectedTabs.add(102);

    // Establish an active 250% boost session first.
    const boostRes = await handleBgRuntimeMessage({
      type: "VOLPITCH_BG_UPDATE_SETTINGS",
      tabId: 102,
      settings: { ...cloneDefaultSettings(), volume: 250, presetId: "custom" },
    });
    assert.equal(boostRes.ok, true);
    assert.equal(env.badgeTextByTab.get(102), "250%");

    // Pause the reset mid-flight before it deletes sessionStore.
    const resetEntered = createDeferred<void>();
    const releaseReset = createDeferred<void>();
    env.onSendMessage = async (tabId, message, defaultHandler) => {
      if (tabId === 102 && message.type === "VOLPITCH_RESET") {
        resetEntered.resolve();
        await releaseReset.promise;
      }
      return defaultHandler();
    };

    const resetPromise = handleBgRuntimeMessage({ type: "VOLPITCH_BG_RESET_TAB", tabId: 102 });
    await resetEntered.promise;

    const popupPromise = handleBgRuntimeMessage({ type: "VOLPITCH_BG_GET_TAB_STATE", tabId: 102 });
    await Promise.resolve();
    await Promise.resolve();

    releaseReset.resolve();
    const [resetRes, popupRes] = await Promise.all([resetPromise, popupPromise]);
    assert.equal(resetRes.ok, true);
    assert.equal(popupRes.ok, true);

    const payload = popupRes.data as TabFullStatePayload;
    assert.equal(payload.settings.volume, 100, "Popup must see reset 100% rather than resurrected 250%");
    assert.equal(env.badgeTextByTab.get(102), "");
    const persisted = env.sessionStore["volpitch_tab_states_v1"] as Record<string, any>;
    assert.equal(persisted?.["102"], undefined, "Session entry must stay cleared after reset");
  } finally {
    env.restore();
  }
});

// ============================================================================
// Bug 2: Failed injection (!injected) never persists fake session or lights up badge
// ============================================================================

test("Round 6 Bug 2: applySettingsToTab & VOLPITCH_BG_UPDATE_SETTINGS fail honestly when !injected without persisting session, overwriting site profile, or lighting badge", async () => {
  const env = installMockExtensionEnv([
    { id: 201, url: "https://restricted.example.com/page", title: "Restricted", active: true },
  ]);
  try {
    // Remember a site profile at 175% beforehand.
    await saveSiteProfile("restricted.example.com", {
      ...cloneDefaultSettings(),
      volume: 175,
      presetId: "custom",
    });

    env.injectionShouldFail = true;

    const res = await handleBgRuntimeMessage({
      type: "VOLPITCH_BG_UPDATE_SETTINGS",
      tabId: 201,
      settings: { ...cloneDefaultSettings(), volume: 300, presetId: "custom" },
    });

    assert.equal(res.ok, false, "VOLPITCH_BG_UPDATE_SETTINGS must return { ok: false } when !injected");
    assert.ok(res.error && res.error.length > 0, "Failure response should include an error reason");

    const sessionMap = (env.sessionStore["volpitch_tab_states_v1"] ?? {}) as Record<string, unknown>;
    assert.equal(sessionMap["201"], undefined, "Must NOT persist fake 300% session when !injected");

    assert.equal(
      env.badgeTextByTab.get(201),
      "",
      "Must NOT light up toolbar badge as if 300% boost succeeded",
    );
    assert.equal(
      env.badgeHistory.some((b) => b.tabId === 201 && b.text !== ""),
      false,
      "Badge must never be set to any non-empty text on failed injection",
    );

    const profile = await getSiteProfile("restricted.example.com");
    assert.equal(
      profile?.settings.volume,
      175,
      "Remembered site profile must NOT be overwritten when injection fails",
    );
  } finally {
    env.restore();
  }
});

test("Round 6 Bug 2: failed injection on a previously boosted tab clears stale session & badge cleanly", async () => {
  const env = installMockExtensionEnv([
    { id: 202, url: "https://stream.example.com/live", title: "Stream", active: true },
  ]);
  try {
    await saveSiteProfile("stream.example.com", {
      ...cloneDefaultSettings(),
      volume: 220,
      presetId: "custom",
    });

    // Initially injected and boosted to 220%.
    const okRes = await applySettingsToTab(
      202,
      { ...cloneDefaultSettings(), volume: 220, presetId: "custom" },
      "https://stream.example.com/live",
    );
    assert.equal(okRes.applied, true);
    assert.equal(env.badgeTextByTab.get(202), "220%");

    // Simulate page becoming uninjectable (e.g. navigated to restricted document or permissions revoked).
    env.injectedTabs.delete(202);
    env.injectionShouldFail = true;

    const failRes = await handleBgRuntimeMessage({
      type: "VOLPITCH_BG_UPDATE_SETTINGS",
      tabId: 202,
      settings: { ...cloneDefaultSettings(), volume: 350, presetId: "custom" },
    });

    assert.equal(failRes.ok, false);
    const sessionMap = (env.sessionStore["volpitch_tab_states_v1"] ?? {}) as Record<string, unknown>;
    assert.equal(sessionMap["202"], undefined, "Stale 220% session must be cleared on failed injection");
    assert.equal(env.badgeTextByTab.get(202), "", "Stale 220% badge must be cleared to empty");

    const profile = await getSiteProfile("stream.example.com");
    assert.equal(profile?.settings.volume, 220, "Saved site profile must stay untouched at 220%");
  } finally {
    env.restore();
  }
});

test("Round 6 Bug 2: VOLPITCH_BG_AB_ACTION returns { ok: false } and clears stale session/badge when !injected", async () => {
  const env = installMockExtensionEnv([
    { id: 203, url: "https://practice.example.com/lesson", title: "Lesson", active: true },
  ]);
  try {
    // Seed an active session and badge first.
    const okRes = await applySettingsToTab(
      203,
      { ...cloneDefaultSettings(), volume: 200, presetId: "custom" },
      "https://practice.example.com/lesson",
    );
    assert.equal(okRes.applied, true);
    assert.equal(env.badgeTextByTab.get(203), "200%");

    // Now simulate controller gone & injection blocked.
    env.injectedTabs.delete(203);
    env.injectionShouldFail = true;

    const abRes = await handleBgRuntimeMessage({
      type: "VOLPITCH_BG_AB_ACTION",
      tabId: 203,
      action: { kind: "set-a" },
    });

    assert.equal(abRes.ok, false, "VOLPITCH_BG_AB_ACTION must NOT return { ok: true } when !injected");
    const sessionMap = (env.sessionStore["volpitch_tab_states_v1"] ?? {}) as Record<string, unknown>;
    assert.equal(sessionMap["203"], undefined, "Stale session must not be re-persisted when !injected");
    assert.equal(env.badgeTextByTab.get(203), "", "Toolbar badge must be cleared when !injected");
  } finally {
    env.restore();
  }
});

test("Round 6 Bug 2: handleGetTabState never lights up badge or persists session when !injected on restricted HTTPS page", async () => {
  const env = installMockExtensionEnv([
    { id: 204, url: "https://addons.mozilla.org/en-US/firefox/", title: "AMO", active: true },
  ]);
  try {
    await saveSiteProfile("addons.mozilla.org", {
      ...cloneDefaultSettings(),
      volume: 300,
      presetId: "custom",
    });

    // Wildcard https://*/* permission may report true while executeScript throws on restricted store pages.
    env.hostAccessAllowed = true;
    env.injectionShouldFail = true;

    const state = await handleGetTabState(204);
    assert.equal(state.settings.volume, 100, "Must report default 100% rather than fake unapplied 300%");
    assert.equal(env.badgeTextByTab.get(204), "", "Must NOT light up 300% badge when !injected");
    const sessionMap = (env.sessionStore["volpitch_tab_states_v1"] ?? {}) as Record<string, unknown>;
    assert.equal(sessionMap["204"], undefined, "Must NOT persist fake session when !injected");
  } finally {
    env.restore();
  }
});

test("Round 6 Bug 2: mid-session host permission revocation causes VOLPITCH_BG_UPDATE_SETTINGS to fail and refreshState to reveal hostPermissionMissing", async () => {
  const env = installMockExtensionEnv([
    { id: 205, url: "https://podcast.example.com/ep1", title: "Podcast", active: true },
  ]);
  try {
    // Active session while permissions were granted.
    const initial = await handleBgRuntimeMessage({
      type: "VOLPITCH_BG_UPDATE_SETTINGS",
      tabId: 205,
      settings: { ...cloneDefaultSettings(), volume: 180, presetId: "custom" },
    });
    assert.equal(initial.ok, true);
    assert.equal(env.badgeTextByTab.get(205), "180%");

    // User revokes host permissions while popup stays open (even if old content script still answers ping).
    env.hostAccessAllowed = false;

    const updateRes = await handleBgRuntimeMessage({
      type: "VOLPITCH_BG_UPDATE_SETTINGS",
      tabId: 205,
      settings: { ...cloneDefaultSettings(), volume: 300, presetId: "custom" },
    });
    assert.equal(updateRes.ok, false, "Update must fail once host permissions are revoked");
    assert.equal(env.badgeTextByTab.get(205), "", "Revoked tab badge must be cleared");
    const sessionMap = (env.sessionStore["volpitch_tab_states_v1"] ?? {}) as Record<string, unknown>;
    assert.equal(sessionMap["205"], undefined, "Revoked tab session must be cleared");

    // Popup then invokes refreshState(targetTabId) -> VOLPITCH_BG_GET_TAB_STATE.
    const refreshRes = await handleBgRuntimeMessage({
      type: "VOLPITCH_BG_GET_TAB_STATE",
      tabId: 205,
    });
    assert.equal(refreshRes.ok, true);
    const payload = refreshRes.data as TabFullStatePayload;
    assert.equal(
      payload.hostPermissionMissing,
      true,
      "Refreshed popup state must surface hostPermissionMissing=true to reveal Grant Site Access banner",
    );
    assert.equal(payload.settings.volume, 100);
  } finally {
    env.restore();
  }
});

test("Round 6 Bug 2: popup.ts triggers refreshState(targetTabId) when VOLPITCH_BG_UPDATE_SETTINGS or VOLPITCH_BG_AB_ACTION returns { ok: false }", () => {
  const popupSrc = fs.readFileSync(path.join(process.cwd(), "src", "ui", "popup.ts"), "utf8");
  assert.match(
    popupSrc,
    /VOLPITCH_BG_UPDATE_SETTINGS[\s\S]*?else if \(!res\.ok && this\.tabId === targetTabId[\s\S]*?await this\.refreshState\(targetTabId\)/,
    "pushSettingsNow() must call refreshState(targetTabId) when VOLPITCH_BG_UPDATE_SETTINGS returns { ok: false }",
  );
  assert.match(
    popupSrc,
    /VOLPITCH_BG_AB_ACTION[\s\S]*?else if \(!res\.ok && this\.tabId === targetTabId[\s\S]*?await this\.refreshState\(targetTabId\)/,
    "dispatchAbAction() must call refreshState(targetTabId) when VOLPITCH_BG_AB_ACTION returns { ok: false }",
  );
});

// ============================================================================
// Bug 3: hasHostAccessForUrl fails closed (false) on permissions.contains errors
// ============================================================================

test("Round 6 Bug 3: hasHostAccessForUrl fails closed (false) when permissions.contains rejects or throws", async () => {
  const env = installMockExtensionEnv();
  try {
    // 1. Asynchronous rejection
    env.permissionsContainsOverride = async () => {
      throw new Error("Permission database temporarily unavailable");
    };
    assert.equal(
      await hasHostAccessForUrl("https://example.com/watch"),
      false,
      "Async rejection in permissions.contains must fail closed (false)",
    );

    // 2. Synchronous throw
    env.permissionsContainsOverride = () => {
      throw new TypeError("Invalid match pattern");
    };
    assert.equal(
      await hasHostAccessForUrl("https://example.com/watch"),
      false,
      "Synchronous throw in permissions.contains must fail closed (false)",
    );

    // 3. First origin check returns false, second wildcard check rejects
    let callCount = 0;
    env.permissionsContainsOverride = async () => {
      callCount += 1;
      if (callCount === 1) return false;
      throw new Error("Wildcard query failed");
    };
    assert.equal(
      await hasHostAccessForUrl("https://example.com/watch"),
      false,
      "Rejection on scheme wildcard fallback must fail closed (false)",
    );

    // 4. Positive controls & port-stripped WebExtension match patterns
    env.permissionQueries.length = 0;
    env.permissionsContainsOverride = async (q) => q.origins[0] === "http://127.0.0.1/*";
    assert.equal(
      await hasHostAccessForUrl("http://127.0.0.1:54321/player.html"),
      true,
      "URL with explicit port must query port-free match pattern http://127.0.0.1/*",
    );
    assert.deepEqual(env.permissionQueries[0], ["http://127.0.0.1/*"]);

    // 5. Unsupported schemes return false without querying permissions API
    env.permissionQueries.length = 0;
    assert.equal(await hasHostAccessForUrl("chrome://extensions"), false);
    assert.equal(await hasHostAccessForUrl("about:blank"), false);
    assert.equal(await hasHostAccessForUrl(undefined), false);
    assert.equal(env.permissionQueries.length, 0);
  } finally {
    env.restore();
  }
});

test("Live-extension UI audit: body.popup-body uses 100% (not 100vw) so Windows vertical scrollbar never causes horizontal overflow", () => {
  const css = fs.readFileSync(path.join(process.cwd(), "extension", "styles", "ui.css"), "utf8");
  const bodyBlock = css.match(/body\.popup-body\s*\{[\s\S]*?\}/)?.[0] ?? "";
  assert.ok(bodyBlock.length > 0, "body.popup-body block must exist");
  assert.ok(!bodyBlock.includes("100vw"), "body.popup-body must NOT use 100vw (overflows Windows 15px scrollbar)");
  assert.match(bodyBlock, /width:\s*min\(380px,\s*100%\)/);
  assert.match(bodyBlock, /max-width:\s*100%/);
});

test("Pair-4 audit regression: CORS shield disables DSP-only presets, Active Audio Tabs badge stays synced, and A-B loop owner survives transient seek readyState dip with a 2nd playing audio", async () => {
  // 1. Source verification for popup CORS preset gating & active tab badge sync
  const popupSrc = fs.readFileSync(path.join(process.cwd(), "src", "ui", "popup.ts"), "utf8");
  assert.match(
    popupSrc,
    /const presetRequiresDsp = id === "voice" \|\| id === "bass" \|\| id === "night"/,
    "CORS shield must disable DSP-only presets (voice/bass/night)",
  );
  assert.match(
    popupSrc,
    /syncCurrentTabBadgeInAudioTabs\(\)/,
    "Popup must sync active tab badge inside Active Audio Tabs when settings or A-B loop change",
  );

  // 2. Live VolPitchTabController test: active A-B loop owner stays pinned across readyState=1 seek
  //    even when a 2nd playing unmuted <audio> exists, yet still clears when owner pauses/detaches
  const { CONTROLLER_GLOBAL_KEY, VolPitchTabController } = await import("../src/content/audio-controller.js");
  const g = globalThis as Record<string, any>;
  const prevDoc = g.document;
  const prevLoc = g.location;
  const prevWin = g.window;
  const prevMO = g.MutationObserver;
  const prevChrome = g.chrome;
  const prevBrowser = g.browser;

  const makeAudio = (src: string, currentTime: number) => ({
    isConnected: true,
    currentSrc: src,
    src,
    srcObject: null,
    paused: false,
    ended: false,
    muted: false,
    volume: 1,
    readyState: 4,
    duration: 10,
    currentTime,
    playbackRate: 1,
    preservesPitch: true,
    getAttribute: (n: string) => (n === "src" ? src : null),
    querySelectorAll: () => [],
    addEventListener: () => {},
    play: () => Promise.resolve(),
  });

  const audio1 = makeAudio("https://studio.example/t1.wav", 1.0);
  const audio2 = makeAudio("https://studio.example/t2.wav", 0.5);
  const mediaList = [audio1];

  g.location = { origin: "https://studio.example" };
  g.MutationObserver = undefined;
  g.window = { setInterval: () => 1, clearInterval: () => {} };
  g.document = {
    documentElement: null,
    querySelectorAll: (sel: string) => (sel === "video, audio" ? mediaList.filter((m) => m.isConnected) : []),
    addEventListener: () => {},
  };
  g.browser = undefined;
  g.chrome = { runtime: { id: "vp-test", onMessage: { addListener() {}, removeListener() {} } } };

  try {
    const ctrl = new VolPitchTabController();
    ctrl.handleAbAction({ kind: "set-a" });
    audio1.currentTime = 3.0;
    const afterB = ctrl.handleAbAction({ kind: "set-b" });
    assert.equal(afterB.abLoop.enabled, true);
    assert.equal(afterB.abLoop.aTime, 1.0);
    assert.equal(afterB.abLoop.bTime, 3.0);

    // Dynamically append 2nd playing unmuted <audio> while audio1 transiently dips readyState=1 during seek
    mediaList.push(audio2);
    audio1.readyState = 1;
    const duringSeek = ctrl.getStatus();
    assert.equal(
      duringSeek.abLoop.enabled,
      true,
      "Active A-B loop owner must stay pinned across transient readyState=1 seek when 2nd audio plays",
    );
    assert.equal(duringSeek.abLoop.aTime, 1.0);
    assert.equal(duringSeek.abLoop.bTime, 3.0);

    // Pausing audio1 cleanly hands primary focus to audio2 and clears old A-B loop
    audio1.readyState = 4;
    audio1.paused = true;
    const afterPause = ctrl.getStatus();
    assert.equal(afterPause.abLoop.enabled, false, "Pausing A-B owner must hand focus to playing audio2 and clear loop");
    ctrl.dispose();
  } finally {
    delete g[CONTROLLER_GLOBAL_KEY];
    g.document = prevDoc;
    g.location = prevLoc;
    g.window = prevWin;
    g.MutationObserver = prevMO;
    g.chrome = prevChrome;
    g.browser = prevBrowser;
  }
});

// ============================================================================
// Round 3 Hardening: SW Cold-Start Live-Controller Fallback, Stale AB Reconcile & Popup Seq Guards
// ============================================================================

test("Round 3 SW cold-start: recovers 300%/+3st/1.5x + A-B loop from live content controller when storage.session is empty, handles volume-up (+25% -> 325%) and reset-audio cleanly, and reconciles stale abLoop after reload", async () => {
  const env = installMockExtensionEnv([
    { id: 301, url: "https://video.example.com/watch?v=r3", title: "Live Track", active: true, audible: true },
  ]);
  try {
    env.injectedTabs.add(301);

    let liveSettings: AudioSettings = {
      ...cloneDefaultSettings(),
      volume: 300,
      semitones: 3,
      speed: 1.5,
      presetId: "custom",
    };
    let liveAbLoop: { aTime: number | null; bTime: number | null; enabled: boolean; loopCount: number } = {
      aTime: 2,
      bTime: 6,
      enabled: true,
      loopCount: 1,
    };

    env.onSendMessage = async (_tabId, message) => {
      if (message.type === "VOLPITCH_PING") {
        return {
          ok: true,
          data: {
            alive: true,
            status: makeStatus({ abLoop: { ...liveAbLoop }, pitchActive: liveSettings.semitones !== 0 }),
            settings: structuredClone(liveSettings),
          },
        };
      }
      if (message.type === "VOLPITCH_APPLY_SETTINGS") {
        liveSettings = structuredClone(message.settings);
        return {
          ok: true,
          data: makeStatus({ abLoop: { ...liveAbLoop }, pitchActive: liveSettings.semitones !== 0 }),
        };
      }
      if (message.type === "VOLPITCH_RESET") {
        liveSettings = cloneDefaultSettings();
        liveAbLoop = createEmptyAbLoop();
        return {
          ok: true,
          data: makeStatus({ abLoop: createEmptyAbLoop(), attachedCount: 0, audioContextState: "uninitialized" }),
        };
      }
      return { ok: true, data: makeStatus({ abLoop: { ...liveAbLoop } }) };
    };

    // 1. storage.session is completely empty (e.g. cold SW restart after session store loss),
    //    yet content controller holds 300% / +3st / 1.5x + A-B loop!
    const recovered = await handleGetTabState(301);
    assert.equal(recovered.settings.volume, 300, "Must recover 300% from live controller instead of resetting to 100%");
    assert.equal(recovered.settings.semitones, 3);
    assert.equal(recovered.settings.speed, 1.5);
    assert.equal(recovered.status.abLoop.enabled, true);
    assert.equal(env.badgeTextByTab.get(301), "AB");

    // 2. Simulate another cold SW start with empty storage.session, then fire volume-up shortcut -> 300% + 25% = 325%!
    delete env.sessionStore["volpitch_tab_states_v1"];
    await handleCommand("volume-up");
    assert.equal(liveSettings.volume, 325, "volume-up after cold SW start must increment 300% -> 325%, never 125%");
    assert.equal(liveSettings.semitones, 3);
    assert.equal(liveSettings.speed, 1.5);
    assert.equal(env.badgeTextByTab.get(301), "AB");

    // 3. Simulate tab reload where storage.session still had stale abLoop.enabled=true,
    //    while fresh content script returns empty abLoop -> handleGetTabState must reconcile storage.session & audioTabs!
    liveAbLoop = createEmptyAbLoop();
    const afterReload = await handleGetTabState(301);
    assert.equal(afterReload.status.abLoop.enabled, false);
    assert.equal(env.badgeTextByTab.get(301), "+3st");
    const persisted = env.sessionStore["volpitch_tab_states_v1"] as Record<string, any>;
    assert.equal(persisted?.["301"]?.abLoop?.enabled, false, "Stale abLoop must be reconciled in storage.session");
    assert.equal(
      afterReload.audioTabs.find((t) => t.tabId === 301)?.badgeText,
      "+3st",
      "Active Audio Tabs pill must reflect reconciled +3st badge instead of stale AB",
    );

    // 4. Fire reset-audio shortcut -> cleanly resets to 100% / 0st / 1.0x and clears badge & storage
    await handleCommand("reset-audio");
    assert.equal(liveSettings.volume, 100);
    assert.equal(liveSettings.semitones, 0);
    assert.equal(liveSettings.speed, 1.0);
    assert.equal(env.badgeTextByTab.get(301), "");
  } finally {
    env.restore();
  }
});

test("Round 3 UI race guard: popup.ts guards handleResetAll, pushSettingsNow, refreshState, and Remember Site with monotonic sequence counters", () => {
  const popupSrc = fs.readFileSync(path.join(process.cwd(), "src", "ui", "popup.ts"), "utf8");
  assert.match(popupSrc, /private settingsSeq = 0;/);
  assert.match(popupSrc, /private refreshSeq = 0;/);
  assert.match(popupSrc, /private rememberSeq = 0;/);
  assert.match(
    popupSrc,
    /VOLPITCH_BG_RESET_TAB[\s\S]*?if \(this\.tabId !== targetTabId \|\| seq !== this\.settingsSeq\) return;/,
    "handleResetAll must drop stale reset response when user clicked a newer preset/volume control",
  );
  assert.match(
    popupSrc,
    /VOLPITCH_BG_GET_TAB_STATE[\s\S]*?if \(reqSeq !== this\.refreshSeq\) return;/,
    "refreshState must drop stale tab-switch responses",
  );
});

test("Round 3 FIFO ordering: VOLPITCH_BG_RESET_TAB enqueues synchronously before tabs.get so rapid Reset -> Bass (130%) never inverts to 100%", async () => {
  const env = installMockExtensionEnv([
    { id: 302, url: "https://audio.example.com/mix", title: "Mix", active: true, audible: true },
  ]);
  try {
    env.injectedTabs.add(302);
    const opsOrder: string[] = [];
    let currentSettings = cloneDefaultSettings();

    env.onSendMessage = async (_tabId, message) => {
      if (message.type === "VOLPITCH_PING") return { ok: true };
      if (message.type === "VOLPITCH_RESET") {
        opsOrder.push("reset");
        currentSettings = cloneDefaultSettings();
        return { ok: true, data: makeStatus() };
      }
      if (message.type === "VOLPITCH_APPLY_SETTINGS") {
        opsOrder.push(`apply:${message.settings.volume}`);
        currentSettings = structuredClone(message.settings);
        return { ok: true, data: makeStatus() };
      }
      return { ok: true, data: makeStatus() };
    };

    // Fire Reset and Bass (130%) back-to-back with 0ms gap (same tick!)
    const pReset = handleBgRuntimeMessage({ type: "VOLPITCH_BG_RESET_TAB", tabId: 302 });
    const pBass = handleBgRuntimeMessage({
      type: "VOLPITCH_BG_UPDATE_SETTINGS",
      tabId: 302,
      settings: { ...cloneDefaultSettings(), volume: 130, eq: { bass: 7, mid: 0, treble: 1 }, presetId: "bass" },
    });
    const [rReset, rBass] = await Promise.all([pReset, pBass]);
    assert.equal(rReset.ok, true);
    assert.equal(rBass.ok, true);
    assert.deepEqual(opsOrder, ["reset", "apply:130"], "Reset must execute strictly before subsequent Bass preset");
    assert.equal(currentSettings.volume, 130);
    assert.equal(env.badgeTextByTab.get(302), "130%");
    const persisted = env.sessionStore["volpitch_tab_states_v1"] as Record<string, any>;
    assert.equal(persisted?.["302"]?.settings?.volume, 130);
  } finally {
    env.restore();
  }
});

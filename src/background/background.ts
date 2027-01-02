/**
 * VolPitch MV3 Background Coordinator (`src/background/background.ts`).
 *
 * Dual-browser compatible:
 *  - Firefox 140.0+ Desktop & Android 142.0+ (Event Page via background.scripts)
 *  - Chrome / Edge 120+ (Service Worker via background.service_worker)
 *
 * Security & Lifecycle Hardening:
 *  - Strictly verifies `sender.id === ext.runtime.id` and extension origin on runtime messages.
 *  - Persists active per-tab states in `storage.session` and purges closed tabs on `tabs.onRemoved`.
 *  - Handles both full-page cross-origin navigations and SPA URL transitions (YouTube/Bilibili)
 *    via `tabs.onUpdated`.
 *  - Detects revoked host permissions gracefully on Firefox MV3 via `permissions.contains`.
 */

import { clampVolume, createEmptyAbLoop, sanitizeAbLoopAction } from "../audio/dsp-math.js";
import {
  cloneDefaultSettings,
  formatBadgeState,
  isDefaultAudioSettings,
  sanitizeAudioSettings,
} from "../shared/presets.js";
import {
  classifyTabNavigationTransition,
  createKeyedSerialQueue,
  createSerialQueue,
  getSiteProfile,
  isSupportedPageUrl,
  isTrustedRuntimeSender,
  normalizeHostname,
  parseTabSessionMap,
  removeSiteProfile,
  removeTabFromSessionMap,
  saveSiteProfile,
  type StoredTabSessionEntry,
} from "../shared/storage.js";
import type {
  AbLoopState,
  AudioSettings,
  MediaStatusSnapshot,
  RuntimeMessage,
  RuntimeResponse,
  TabAudioSummary,
  TabFullStatePayload,
} from "../shared/types.js";

/* eslint-disable @typescript-eslint/no-explicit-any */
const g = globalThis as Record<string, any>;
function getExt(): any {
  return g.browser ?? g.chrome;
}

const SESSION_TABS_KEY = "volpitch_tab_states_v1";
export const POLL_RECOVER_COOLDOWN_MS = 1500;

const memoryFallbackMap: Record<string, StoredTabSessionEntry> = {};
const sessionWriteQueue = createSerialQueue();
const tabMutationQueue = createKeyedSerialQueue<number>();

function isValidTabId(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function emptyStatus(): MediaStatusSnapshot {
  return {
    mediaCount: 0,
    attachedCount: 0,
    corsDegradedCount: 0,
    corsDegraded: false,
    playing: false,
    isLiveStream: false,
    currentTime: 0,
    duration: 0,
    audioContextState: "uninitialized",
    pitchActive: false,
    abLoop: createEmptyAbLoop(),
    meter: { rms: 0, peak: 0, db: -60, clipping: false, active: false },
  };
}

async function readSessionMap(): Promise<Record<string, StoredTabSessionEntry>> {
  const sessionArea = getExt()?.storage?.session;
  if (!sessionArea?.get) {
    return parseTabSessionMap(memoryFallbackMap);
  }
  try {
    const res = await sessionArea.get(SESSION_TABS_KEY);
    return parseTabSessionMap(res?.[SESSION_TABS_KEY]);
  } catch {
    return parseTabSessionMap(memoryFallbackMap);
  }
}

async function writeSessionMap(map: Record<string, StoredTabSessionEntry>): Promise<void> {
  Object.keys(memoryFallbackMap).forEach((k) => delete memoryFallbackMap[k]);
  Object.assign(memoryFallbackMap, map);

  const sessionArea = getExt()?.storage?.session;
  if (!sessionArea?.set) return;
  try {
    await sessionArea.set({ [SESSION_TABS_KEY]: map });
  } catch {
    // ignore storage write failures
  }
}

async function getTabStoredEntry(tabId: number): Promise<StoredTabSessionEntry | null> {
  const map = await readSessionMap();
  const entry = map[String(tabId)];
  if (!entry) return null;
  return {
    settings: sanitizeAudioSettings(entry.settings),
    abLoop: entry.abLoop ?? createEmptyAbLoop(),
    hostname: entry.hostname ?? null,
    updatedAt: entry.updatedAt ?? Date.now(),
  };
}

async function setTabStoredEntry(
  tabId: number,
  settings: AudioSettings,
  abLoop: AbLoopState,
  hostname?: string | null,
): Promise<void> {
  return sessionWriteQueue.enqueue(async () => {
    const map = await readSessionMap();
    const clean = sanitizeAudioSettings(settings);
    if (isDefaultAudioSettings(clean, abLoop)) {
      const pruned = removeTabFromSessionMap(map, tabId);
      await writeSessionMap(pruned);
      return;
    }
    map[String(tabId)] = {
      settings: clean,
      abLoop,
      hostname: hostname ?? map[String(tabId)]?.hostname ?? null,
      updatedAt: Date.now(),
    };
    await writeSessionMap(map);
  });
}

async function deleteTabStoredEntry(tabId: number): Promise<void> {
  return sessionWriteQueue.enqueue(async () => {
    const map = await readSessionMap();
    if (String(tabId) in map) {
      const pruned = removeTabFromSessionMap(map, tabId);
      await writeSessionMap(pruned);
    }
  });
}

export async function hasHostAccessForUrl(url: string | undefined): Promise<boolean> {
  if (!url || !isSupportedPageUrl(url)) return false;
  const permsApi = getExt()?.permissions;
  if (!permsApi?.contains) return true;
  try {
    const parsed = new URL(url);
    const originPattern = `${parsed.protocol}//${parsed.hostname}/*`;
    const hasSpecific = await permsApi.contains({ origins: [originPattern] });
    if (hasSpecific) return true;
    const schemeWildcard = parsed.protocol === "https:" ? "https://*/*" : "http://*/*";
    return Boolean(await permsApi.contains({ origins: [schemeWildcard] }));
  } catch {
    return false;
  }
}

async function updateTabBadge(
  tabId: number,
  settings: AudioSettings,
  abLoop?: AbLoopState | null,
): Promise<void> {
  const actionApi = getExt()?.action;
  if (!actionApi?.setBadgeText) return;

  const visual = formatBadgeState(settings, abLoop);
  try {
    await actionApi.setBadgeText({ tabId, text: visual.text });
    if (visual.text) {
      await actionApi.setBadgeBackgroundColor({ tabId, color: visual.color });
      if (typeof actionApi.setBadgeTextColor === "function") {
        await actionApi.setBadgeTextColor({ tabId, color: "#FFFFFF" });
      }
    }
  } catch {
    // Tab may have closed while updating badge
  }
}

async function sendMessageToTab<T = unknown>(
  tabId: number,
  message: RuntimeMessage,
): Promise<RuntimeResponse<T> | null> {
  const tabsApi = getExt()?.tabs;
  if (!tabsApi?.sendMessage) return null;
  try {
    const res = await tabsApi.sendMessage(tabId, message);
    return (res as RuntimeResponse<T>) ?? null;
  } catch {
    return null;
  }
}

interface ControllerPingPayload {
  alive?: boolean;
  status?: MediaStatusSnapshot;
  settings?: AudioSettings;
}

async function probeLiveController(
  tabId: number,
): Promise<{ settings: AudioSettings; status: MediaStatusSnapshot } | null> {
  const ping = await sendMessageToTab<ControllerPingPayload>(tabId, { type: "VOLPITCH_PING" });
  if (!ping?.ok || !ping.data?.settings) return null;
  const liveSettings = sanitizeAudioSettings(ping.data.settings);
  const liveStatus = ping.data.status ?? emptyStatus();
  if (isDefaultAudioSettings(liveSettings, liveStatus.abLoop)) return null;
  return { settings: liveSettings, status: liveStatus };
}

async function ensureControllerInjected(tabId: number): Promise<boolean> {
  const ping = await sendMessageToTab(tabId, { type: "VOLPITCH_PING" });
  if (ping?.ok) return true;

  const scriptingApi = getExt()?.scripting;
  if (!scriptingApi?.executeScript) return false;
  try {
    await scriptingApi.executeScript({
      target: { tabId, allFrames: false },
      files: ["audio-controller.js"],
    });
    const verify = await sendMessageToTab(tabId, { type: "VOLPITCH_PING" });
    return Boolean(verify?.ok);
  } catch {
    return false;
  }
}

async function getTabByIdOrActive(tabId?: number): Promise<any | null> {
  const tabsApi = getExt()?.tabs;
  if (!tabsApi) return null;
  try {
    if (isValidTabId(tabId)) {
      return await tabsApi.get(tabId);
    }
    const lastFocused = await tabsApi.query({ active: true, lastFocusedWindow: true });
    if (lastFocused?.[0]) return lastFocused[0];
    const current = await tabsApi.query({ active: true, currentWindow: true });
    return current?.[0] ?? null;
  } catch {
    return null;
  }
}

async function listAudioTabs(activeTabId: number): Promise<TabAudioSummary[]> {
  const tabsApi = getExt()?.tabs;
  if (!tabsApi?.query) return [];
  try {
    const allTabs: any[] = await tabsApi.query({});
    const sessionMap = await readSessionMap();
    const summaries: TabAudioSummary[] = [];

    for (const tab of allTabs) {
      if (!isValidTabId(tab.id)) continue;
      const entry = sessionMap[String(tab.id)];
      const controlled = Boolean(entry);
      const audible = Boolean(tab.audible);
      const mutedInfo = Boolean(tab.mutedInfo?.muted);
      if (!audible && !controlled) continue;

      const settings = entry ? sanitizeAudioSettings(entry.settings) : cloneDefaultSettings();
      const badge = formatBadgeState(settings, entry?.abLoop);
      const hostname = normalizeHostname(tab.url) ?? "";
      summaries.push({
        tabId: tab.id,
        title: String(tab.title || hostname || `Tab ${tab.id}`),
        hostname,
        audible,
        mutedInfo,
        active: tab.id === activeTabId,
        controlled,
        settings,
        badgeText: badge.text,
      });
    }

    summaries.sort((a, b) => {
      if (a.active !== b.active) return a.active ? -1 : 1;
      if (a.audible !== b.audible) return a.audible ? -1 : 1;
      if (a.controlled !== b.controlled) return a.controlled ? -1 : 1;
      return a.tabId - b.tabId;
    });

    return summaries;
  } catch {
    return [];
  }
}

export interface ApplySettingsResult {
  applied: boolean;
  settings: AudioSettings;
  status: MediaStatusSnapshot;
  error?: string;
}

export async function applySettingsToTab(
  tabId: number,
  rawSettings: AudioSettings,
  tabUrl?: string,
  options?: { clearStaleOnFailure?: boolean },
): Promise<ApplySettingsResult> {
  const settings = sanitizeAudioSettings(rawSettings);
  const host = normalizeHostname(tabUrl);
  const clearStaleOnFailure = options?.clearStaleOnFailure ?? true;

  const clearStale = async (): Promise<void> => {
    if (!clearStaleOnFailure) return;
    await deleteTabStoredEntry(tabId);
    await updateTabBadge(tabId, cloneDefaultSettings(), createEmptyAbLoop());
  };

  if (tabUrl !== undefined && (!isSupportedPageUrl(tabUrl) || !(await hasHostAccessForUrl(tabUrl)))) {
    await clearStale();
    return {
      applied: false,
      settings: cloneDefaultSettings(),
      status: emptyStatus(),
      error: "Host access unavailable for tab",
    };
  }

  const injected = await ensureControllerInjected(tabId);
  if (!injected) {
    await clearStale();
    return {
      applied: false,
      settings: cloneDefaultSettings(),
      status: emptyStatus(),
      error: "Audio controller could not be injected into tab",
    };
  }

  const res = await sendMessageToTab<MediaStatusSnapshot>(tabId, {
    type: "VOLPITCH_APPLY_SETTINGS",
    settings,
  });
  if (!res?.ok) {
    await clearStale();
    return {
      applied: false,
      settings: cloneDefaultSettings(),
      status: emptyStatus(),
      error: res?.error ?? "Audio controller failed to apply settings",
    };
  }

  const status = res.data ?? emptyStatus();
  await setTabStoredEntry(tabId, settings, status.abLoop, host);
  await updateTabBadge(tabId, settings, status.abLoop);

  if (host) {
    const existingProfile = await getSiteProfile(host);
    if (existingProfile) {
      await saveSiteProfile(host, settings);
    }
  }

  return { applied: true, settings, status };
}

async function resetTabAudio(tabId: number, tabUrl?: string): Promise<MediaStatusSnapshot> {
  const defaults = cloneDefaultSettings();
  let status = emptyStatus();

  const ping = await sendMessageToTab(tabId, { type: "VOLPITCH_PING" });
  if (ping?.ok) {
    const res = await sendMessageToTab<MediaStatusSnapshot>(tabId, { type: "VOLPITCH_RESET" });
    if (res?.ok && res.data) {
      status = res.data;
    }
  }

  await deleteTabStoredEntry(tabId);
  await updateTabBadge(tabId, defaults, createEmptyAbLoop());

  const host = normalizeHostname(tabUrl);
  if (host) {
    const existingProfile = await getSiteProfile(host);
    if (existingProfile) {
      await saveSiteProfile(host, defaults);
    }
  }

  return status;
}

function enqueueResetTabAudio(tabId: number): Promise<MediaStatusSnapshot> {
  return tabMutationQueue.enqueue(tabId, async () => {
    const tab = await getTabByIdOrActive(tabId);
    return resetTabAudio(tabId, tab?.url);
  });
}

export interface PollStatusRecoverDeps {
  sendGetStatus: (tabId: number) => Promise<RuntimeResponse<MediaStatusSnapshot> | null>;
  getTab: (tabId: number) => Promise<{ id?: number; url?: string } | null>;
  hasHostAccess: (url: string | undefined) => Promise<boolean>;
  ensureInjected: (tabId: number) => Promise<boolean>;
  getStoredEntry: (tabId: number) => Promise<StoredTabSessionEntry | null>;
  getProfile: (hostname: string) => Promise<{ settings: AudioSettings } | null>;
  applySettings: (
    tabId: number,
    settings: AudioSettings,
    tabUrl?: string,
  ) => Promise<{ settings: AudioSettings; status: MediaStatusSnapshot }>;
  clearStaleSession: (tabId: number) => Promise<void>;
  enqueueTab: <T>(tabId: number, task: () => Promise<T>) => Promise<T>;
  now?: () => number;
  cooldownMs?: number;
}

export interface PollStatusRecoverer {
  pollStatus: (tabId: number) => Promise<MediaStatusSnapshot>;
  clearTab: (tabId: number) => void;
}

/**
 * Polls live tab status and transparently recovers if the tab reloaded or navigated
 * while the popup stayed open (guarded by a per-tab cooldown so navigation never spin-loops).
 */
export function createPollStatusRecoverer(deps: PollStatusRecoverDeps): PollStatusRecoverer {
  const lastRecoverAttempt = new Map<number, number>();
  const nowFn = deps.now ?? (() => Date.now());
  const cooldownMs = deps.cooldownMs ?? POLL_RECOVER_COOLDOWN_MS;

  return {
    async pollStatus(tabId: number): Promise<MediaStatusSnapshot> {
      const direct = await deps.sendGetStatus(tabId);
      if (direct?.ok && direct.data) {
        lastRecoverAttempt.delete(tabId);
        return direct.data;
      }

      const now = nowFn();
      const prevAttempt = lastRecoverAttempt.get(tabId);
      if (prevAttempt !== undefined && now - prevAttempt < cooldownMs) {
        return emptyStatus();
      }
      lastRecoverAttempt.set(tabId, now);

      return deps.enqueueTab(tabId, async () => {
        const retry = await deps.sendGetStatus(tabId);
        if (retry?.ok && retry.data) {
          lastRecoverAttempt.delete(tabId);
          return retry.data;
        }

        const tab = await deps.getTab(tabId);
        if (!tab || !isValidTabId(tab.id) || !isSupportedPageUrl(tab.url)) {
          return emptyStatus();
        }
        if (!(await deps.hasHostAccess(tab.url))) {
          return emptyStatus();
        }

        const injected = await deps.ensureInjected(tabId);
        if (!injected) {
          return emptyStatus();
        }

        const hostname = normalizeHostname(tab.url);
        const stored = await deps.getStoredEntry(tabId);
        const profile = hostname ? await deps.getProfile(hostname) : null;
        const transition = classifyTabNavigationTransition({
          previousHostname: stored?.hostname,
          newHostname: hostname,
          hasRememberedProfile: Boolean(profile),
          hasActiveSession: Boolean(stored),
        });

        if (transition === "apply-profile" && profile) {
          const applied = await deps.applySettings(tabId, profile.settings, tab.url);
          return applied.status;
        }
        if (transition === "reapply-session" && stored) {
          const applied = await deps.applySettings(tabId, stored.settings, tab.url);
          return applied.status;
        }
        if (transition === "clear-stale") {
          await deps.clearStaleSession(tabId);
        }

        const polled = await deps.sendGetStatus(tabId);
        return polled?.ok && polled.data ? polled.data : emptyStatus();
      });
    },
    clearTab(tabId: number): void {
      lastRecoverAttempt.delete(tabId);
    },
  };
}

const pollStatusRecoverer = createPollStatusRecoverer({
  sendGetStatus: (tabId) =>
    sendMessageToTab<MediaStatusSnapshot>(tabId, { type: "VOLPITCH_GET_STATUS" }),
  getTab: (tabId) => getTabByIdOrActive(tabId),
  hasHostAccess: (url) => hasHostAccessForUrl(url),
  ensureInjected: (tabId) => ensureControllerInjected(tabId),
  getStoredEntry: (tabId) => getTabStoredEntry(tabId),
  getProfile: (hostname) => getSiteProfile(hostname),
  applySettings: (tabId, settings, tabUrl) => applySettingsToTab(tabId, settings, tabUrl),
  clearStaleSession: async (tabId) => {
    await deleteTabStoredEntry(tabId);
    await updateTabBadge(tabId, cloneDefaultSettings(), createEmptyAbLoop());
  },
  enqueueTab: (tabId, task) => tabMutationQueue.enqueue(tabId, task),
});

export async function handleGetTabState(requestedTabId?: number): Promise<TabFullStatePayload> {
  const initialTab = await getTabByIdOrActive(requestedTabId);
  if (!initialTab || !isValidTabId(initialTab.id)) {
    return {
      tabId: -1,
      title: "",
      hostname: null,
      supported: false,
      hostPermissionMissing: false,
      rememberSite: false,
      settings: cloneDefaultSettings(),
      status: emptyStatus(),
      audioTabs: [],
    };
  }

  const tabId: number = initialTab.id;

  return tabMutationQueue.enqueue(tabId, async () => {
    const tab = (await getTabByIdOrActive(tabId)) ?? initialTab;
    const supported = isSupportedPageUrl(tab.url);
    const hostname = normalizeHostname(tab.url);
    const hostPermissionMissing = supported ? !(await hasHostAccessForUrl(tab.url)) : false;
    const siteProfile = hostname ? await getSiteProfile(hostname) : null;
    const stored = await getTabStoredEntry(tabId);

    let settings = stored?.settings ?? siteProfile?.settings ?? cloneDefaultSettings();
    let status = emptyStatus();

    if (supported && !hostPermissionMissing) {
      let liveRecovered = false;
      if (!stored) {
        const live = await probeLiveController(tabId);
        if (live) {
          settings = live.settings;
          status = live.status;
          liveRecovered = true;
          await setTabStoredEntry(tabId, settings, status.abLoop, hostname);
        }
      }

      if (!liveRecovered) {
        const injected = await ensureControllerInjected(tabId);
        if (injected) {
          if (!isDefaultAudioSettings(settings, stored?.abLoop)) {
            const applied = await sendMessageToTab<MediaStatusSnapshot>(tabId, {
              type: "VOLPITCH_APPLY_SETTINGS",
              settings,
            });
            if (applied?.ok) {
              if (applied.data) status = applied.data;
              const abChanged =
                Boolean(stored?.abLoop?.enabled) !== Boolean(status.abLoop.enabled) ||
                stored?.abLoop?.aTime !== status.abLoop.aTime ||
                stored?.abLoop?.bTime !== status.abLoop.bTime;
              if (!stored || abChanged) {
                await setTabStoredEntry(tabId, settings, status.abLoop, hostname);
              }
            } else {
              settings = cloneDefaultSettings();
              await deleteTabStoredEntry(tabId);
            }
          } else {
            const polled = await sendMessageToTab<MediaStatusSnapshot>(tabId, {
              type: "VOLPITCH_GET_STATUS",
            });
            if (polled?.ok && polled.data) status = polled.data;
          }
        } else {
          settings = cloneDefaultSettings();
          await deleteTabStoredEntry(tabId);
        }
      }
    } else {
      settings = cloneDefaultSettings();
      await deleteTabStoredEntry(tabId);
    }

    await updateTabBadge(tabId, settings, status.abLoop);
    const audioTabs = await listAudioTabs(tabId);

    return {
      tabId,
      title: String(tab.title || hostname || ""),
      hostname,
      supported,
      hostPermissionMissing,
      rememberSite: Boolean(siteProfile),
      settings,
      status,
      audioTabs,
    };
  });
}

// ============================================================================
// Auto-Restore Remembered Sites & Cross-Origin / SPA Navigation Handling
// ============================================================================
getExt()?.tabs?.onUpdated?.addListener?.(
  async (tabId: number, changeInfo: { status?: string; url?: string }, tab: any) => {
    if (!isValidTabId(tabId)) return;
    const isComplete = changeInfo?.status === "complete";
    const isUrlChange = typeof changeInfo?.url === "string";
    if (!isComplete && !isUrlChange) return;

    await tabMutationQueue.enqueue(tabId, async () => {
      const currentUrl = changeInfo?.url ?? tab?.url;
      const host = normalizeHostname(currentUrl);
      const prev = await getTabStoredEntry(tabId);
      const profile = host ? await getSiteProfile(host) : null;

      const transition = classifyTabNavigationTransition({
        previousHostname: prev?.hostname,
        newHostname: host,
        hasRememberedProfile: Boolean(profile),
        hasActiveSession: Boolean(prev),
      });

      if (transition === "noop") return;

      if (transition === "clear-stale") {
        await deleteTabStoredEntry(tabId);
        await updateTabBadge(tabId, cloneDefaultSettings(), createEmptyAbLoop());
        return;
      }

      if (!currentUrl || !isSupportedPageUrl(currentUrl)) return;
      if (!(await hasHostAccessForUrl(currentUrl))) {
        if (prev) {
          await deleteTabStoredEntry(tabId);
          await updateTabBadge(tabId, cloneDefaultSettings(), createEmptyAbLoop());
        }
        return;
      }

      if (transition === "apply-profile" && profile) {
        await applySettingsToTab(tabId, profile.settings, currentUrl, {
          clearStaleOnFailure: isComplete,
        });
        return;
      }

      if (transition === "reapply-session" && prev) {
        await applySettingsToTab(tabId, prev.settings, currentUrl, {
          clearStaleOnFailure: isComplete,
        });
      }
    });
  },
);

getExt()?.tabs?.onRemoved?.addListener?.(async (tabId: number) => {
  if (!isValidTabId(tabId)) return;
  pollStatusRecoverer.clearTab(tabId);
  await tabMutationQueue.enqueue(tabId, async () => {
    await deleteTabStoredEntry(tabId);
  });
});

// ============================================================================
// Keyboard Shortcuts (`volume-up`, `volume-down`, `reset-audio`)
// ============================================================================
export async function handleCommand(command: string): Promise<void> {
  const tab = await getTabByIdOrActive();
  if (!tab || !isValidTabId(tab.id) || !isSupportedPageUrl(tab.url)) return;
  if (!(await hasHostAccessForUrl(tab.url))) return;

  const tabId: number = tab.id;
  await tabMutationQueue.enqueue(tabId, async () => {
    if (command === "reset-audio") {
      await resetTabAudio(tabId, tab.url);
      return;
    }

    if (command === "volume-up" || command === "volume-down") {
      const stored = await getTabStoredEntry(tabId);
      const live = stored ? null : await probeLiveController(tabId);
      const host = normalizeHostname(tab.url);
      const profile = host ? await getSiteProfile(host) : null;
      const base = stored?.settings ?? live?.settings ?? profile?.settings ?? cloneDefaultSettings();
      const delta = command === "volume-up" ? 25 : -25;
      const nextVolume = clampVolume(base.volume + delta);
      const nextSettings: AudioSettings = {
        ...base,
        volume: nextVolume,
        muted: nextVolume === 0,
        presetId: "custom",
      };
      await applySettingsToTab(tabId, nextSettings, tab.url);
    }
  });
}

getExt()?.commands?.onCommand?.addListener?.((command: string) => {
  void handleCommand(command);
});

// ============================================================================
// Runtime Message Router (Popup <-> Background) — Strictly Sender-Verified
// ============================================================================
export async function handleBgRuntimeMessage(message: RuntimeMessage): Promise<RuntimeResponse> {
  switch (message.type) {
    case "VOLPITCH_BG_GET_TAB_STATE": {
      const safeTabId = isValidTabId(message.tabId) ? message.tabId : undefined;
      const payload = await handleGetTabState(safeTabId);
      return { ok: true, data: payload };
    }

    case "VOLPITCH_BG_UPDATE_SETTINGS": {
      if (!isValidTabId(message.tabId)) {
        return { ok: false, error: "Invalid tabId" };
      }
      const tabId = message.tabId;
      const result = await tabMutationQueue.enqueue(tabId, async () => {
        const tab = await getTabByIdOrActive(tabId);
        return applySettingsToTab(tabId, message.settings, tab?.url);
      });
      if (!result.applied) {
        return {
          ok: false,
          error: result.error ?? "Audio controller could not be injected into tab",
        };
      }
      return {
        ok: true,
        data: { settings: result.settings, status: result.status },
      };
    }

    case "VOLPITCH_BG_RESET_TAB": {
      if (!isValidTabId(message.tabId)) {
        return { ok: false, error: "Invalid tabId" };
      }
      const status = await enqueueResetTabAudio(message.tabId);
      return {
        ok: true,
        data: { settings: cloneDefaultSettings(), status },
      };
    }

    case "VOLPITCH_BG_AB_ACTION": {
      if (!isValidTabId(message.tabId)) {
        return { ok: false, error: "Invalid tabId" };
      }
      const safeAction = sanitizeAbLoopAction(message.action);
      if (!safeAction) {
        return { ok: false, error: "Invalid A-B loop action" };
      }
      const tabId = message.tabId;
      return tabMutationQueue.enqueue(tabId, async () => {
        const tab = await getTabByIdOrActive(tabId);
        const clearStale = async (): Promise<void> => {
          await deleteTabStoredEntry(tabId);
          await updateTabBadge(tabId, cloneDefaultSettings(), createEmptyAbLoop());
        };
        if (
          tab?.url !== undefined &&
          (!isSupportedPageUrl(tab.url) || !(await hasHostAccessForUrl(tab.url)))
        ) {
          await clearStale();
          return { ok: false, error: "Host access unavailable for tab" };
        }
        const injected = await ensureControllerInjected(tabId);
        if (!injected) {
          await clearStale();
          return { ok: false, error: "Audio controller could not be injected into tab" };
        }
        const res = await sendMessageToTab<MediaStatusSnapshot>(tabId, {
          type: "VOLPITCH_AB_ACTION",
          action: safeAction,
        });
        if (!res?.ok || !res.data) {
          await clearStale();
          return {
            ok: false,
            error: res?.error ?? "Audio controller failed to apply A-B loop action",
          };
        }
        const nextStatus = res.data;
        const stored = await getTabStoredEntry(tabId);
        const settings = stored?.settings ?? cloneDefaultSettings();
        await setTabStoredEntry(
          tabId,
          settings,
          nextStatus.abLoop,
          normalizeHostname(tab?.url),
        );
        await updateTabBadge(tabId, settings, nextStatus.abLoop);
        return { ok: true, data: nextStatus };
      });
    }

    case "VOLPITCH_BG_POLL_STATUS": {
      if (!isValidTabId(message.tabId)) {
        return { ok: false, error: "Invalid tabId" };
      }
      const tabId = message.tabId;
      const pollStartedAt = Date.now();
      const storedBefore = await getTabStoredEntry(tabId);
      const status = await pollStatusRecoverer.pollStatus(tabId);
      // If an active A-B loop auto-cleared in the content controller (e.g. SPA video src
      // change), reconcile stored session + toolbar badge without clobbering newer actions.
      if (storedBefore?.abLoop?.enabled && !status.abLoop.enabled) {
        await tabMutationQueue.enqueue(tabId, async () => {
          const latest = await getTabStoredEntry(tabId);
          if (latest?.abLoop?.enabled && latest.updatedAt <= pollStartedAt) {
            await setTabStoredEntry(tabId, latest.settings, status.abLoop, latest.hostname);
            await updateTabBadge(tabId, latest.settings, status.abLoop);
          }
        });
      }
      return { ok: true, data: status };
    }

    case "VOLPITCH_BG_LIST_TABS": {
      const active = await getTabByIdOrActive();
      const list = await listAudioTabs(isValidTabId(active?.id) ? active.id : -1);
      return { ok: true, data: list };
    }

    case "VOLPITCH_BG_FOCUS_TAB": {
      if (!isValidTabId(message.tabId)) {
        return { ok: false, error: "Invalid tabId" };
      }
      const tab = await getTabByIdOrActive(message.tabId);
      const extApi = getExt();
      if (tab && isValidTabId(tab.id)) {
        await extApi?.tabs?.update?.(tab.id, { active: true });
        if (typeof tab.windowId === "number" && extApi?.windows?.update) {
          try {
            await extApi.windows.update(tab.windowId, { focused: true });
          } catch {
            // Android Firefox has no windows.update
          }
        }
      }
      return { ok: true };
    }

    case "VOLPITCH_BG_TOGGLE_TAB_MUTE": {
      if (!isValidTabId(message.tabId)) {
        return { ok: false, error: "Invalid tabId" };
      }
      const tab = await getTabByIdOrActive(message.tabId);
      if (tab && isValidTabId(tab.id)) {
        const nextMuted = !Boolean(tab.mutedInfo?.muted);
        await getExt()?.tabs?.update?.(tab.id, { muted: nextMuted });
      }
      const active = await getTabByIdOrActive();
      const list = await listAudioTabs(isValidTabId(active?.id) ? active.id : -1);
      return { ok: true, data: list };
    }

    case "VOLPITCH_BG_SET_SITE_REMEMBER": {
      const host = normalizeHostname(message.hostname);
      if (!host) {
        return { ok: false, error: "Invalid hostname" };
      }
      if (message.remember) {
        await saveSiteProfile(host, message.settings);
      } else {
        await removeSiteProfile(host);
      }
      return { ok: true, data: { remember: Boolean(message.remember) } };
    }

    default:
      return { ok: false, error: `Unsupported background message type` };
  }
}

getExt()?.runtime?.onMessage?.addListener?.(
  (
    message: RuntimeMessage,
    sender: { id?: string; url?: string; tab?: { id?: number } } | undefined,
    sendResponse: (res: RuntimeResponse) => void,
  ) => {
    if (!isTrustedRuntimeSender(sender, getExt()?.runtime?.id, true)) {
      return false;
    }
    if (!message || typeof message !== "object" || typeof message.type !== "string") {
      return false;
    }
    if (!message.type.startsWith("VOLPITCH_BG_")) {
      return false;
    }

    (async () => {
      try {
        const response = await handleBgRuntimeMessage(message);
        sendResponse(response);
      } catch (err) {
        sendResponse({
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    })();

    return true;
  },
);

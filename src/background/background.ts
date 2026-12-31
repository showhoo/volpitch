/**
 * VolPitch MV3 Background Coordinator (`src/background/background.ts`).
 *
 * Dual-browser compatible:
 *  - Firefox 140.0+ Desktop & Android 142.0+ (Event Page via background.scripts)
 *  - Chrome / Edge 120+ (Service Worker via background.service_worker)
 *
 * Zero global-only state: per-tab active settings persist in `storage.session`
 * (surviving Service Worker restarts), and per-site profiles persist in `storage.local`.
 */

import { clampVolume, createEmptyAbLoop } from "../audio/dsp-math.js";
import {
  cloneDefaultSettings,
  formatBadgeState,
  isDefaultAudioSettings,
  sanitizeAudioSettings,
} from "../shared/presets.js";
import {
  getSiteProfile,
  isSupportedPageUrl,
  normalizeHostname,
  removeSiteProfile,
  saveSiteProfile,
} from "../shared/storage.js";
import type {
  AbLoopAction,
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
const ext: any = g.browser ?? g.chrome;

const SESSION_TABS_KEY = "volpitch_tab_states_v1";

interface StoredTabEntry {
  settings: AudioSettings;
  abLoop: AbLoopState;
  updatedAt: number;
}

const memoryFallbackMap: Record<string, StoredTabEntry> = {};

function emptyStatus(): MediaStatusSnapshot {
  return {
    mediaCount: 0,
    attachedCount: 0,
    corsDegradedCount: 0,
    corsDegraded: false,
    playing: false,
    currentTime: 0,
    duration: 0,
    audioContextState: "uninitialized",
    pitchActive: false,
    abLoop: createEmptyAbLoop(),
    meter: { rms: 0, peak: 0, db: -60, clipping: false, active: false },
  };
}

async function readSessionMap(): Promise<Record<string, StoredTabEntry>> {
  const sessionArea = ext?.storage?.session;
  if (!sessionArea?.get) {
    return { ...memoryFallbackMap };
  }
  try {
    const res = await sessionArea.get(SESSION_TABS_KEY);
    const raw = res?.[SESSION_TABS_KEY];
    if (raw && typeof raw === "object" && !Array.isArray(raw)) {
      return raw as Record<string, StoredTabEntry>;
    }
    return {};
  } catch {
    return { ...memoryFallbackMap };
  }
}

async function writeSessionMap(map: Record<string, StoredTabEntry>): Promise<void> {
  Object.keys(memoryFallbackMap).forEach((k) => delete memoryFallbackMap[k]);
  Object.assign(memoryFallbackMap, map);

  const sessionArea = ext?.storage?.session;
  if (!sessionArea?.set) return;
  try {
    await sessionArea.set({ [SESSION_TABS_KEY]: map });
  } catch {
    // ignore storage write failures
  }
}

async function getTabStoredEntry(tabId: number): Promise<StoredTabEntry | null> {
  const map = await readSessionMap();
  const entry = map[String(tabId)];
  if (!entry) return null;
  return {
    settings: sanitizeAudioSettings(entry.settings),
    abLoop: entry.abLoop ?? createEmptyAbLoop(),
    updatedAt: entry.updatedAt ?? Date.now(),
  };
}

async function setTabStoredEntry(
  tabId: number,
  settings: AudioSettings,
  abLoop: AbLoopState,
): Promise<void> {
  const map = await readSessionMap();
  const clean = sanitizeAudioSettings(settings);
  if (isDefaultAudioSettings(clean, abLoop)) {
    delete map[String(tabId)];
  } else {
    map[String(tabId)] = {
      settings: clean,
      abLoop,
      updatedAt: Date.now(),
    };
  }
  await writeSessionMap(map);
}

async function deleteTabStoredEntry(tabId: number): Promise<void> {
  const map = await readSessionMap();
  if (String(tabId) in map) {
    delete map[String(tabId)];
    await writeSessionMap(map);
  }
}

async function updateTabBadge(
  tabId: number,
  settings: AudioSettings,
  abLoop?: AbLoopState | null,
): Promise<void> {
  const actionApi = ext?.action;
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
  if (!ext?.tabs?.sendMessage) return null;
  try {
    const res = await ext.tabs.sendMessage(tabId, message);
    return (res as RuntimeResponse<T>) ?? null;
  } catch {
    return null;
  }
}

async function ensureControllerInjected(tabId: number): Promise<boolean> {
  const ping = await sendMessageToTab(tabId, { type: "VOLPITCH_PING" });
  if (ping?.ok) return true;

  if (!ext?.scripting?.executeScript) return false;
  try {
    await ext.scripting.executeScript({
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
  if (!ext?.tabs) return null;
  try {
    if (typeof tabId === "number") {
      return await ext.tabs.get(tabId);
    }
    const tabs = await ext.tabs.query({ active: true, currentWindow: true });
    return tabs?.[0] ?? null;
  } catch {
    return null;
  }
}

async function listAudioTabs(activeTabId: number): Promise<TabAudioSummary[]> {
  if (!ext?.tabs?.query) return [];
  try {
    const allTabs: any[] = await ext.tabs.query({});
    const sessionMap = await readSessionMap();
    const summaries: TabAudioSummary[] = [];

    for (const tab of allTabs) {
      if (typeof tab.id !== "number") continue;
      const entry = sessionMap[String(tab.id)];
      const controlled = Boolean(entry);
      const audible = Boolean(tab.audible);
      const mutedInfo = Boolean(tab.mutedInfo?.muted);
      if (!audible && !controlled && tab.id !== activeTabId) continue;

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

async function applySettingsToTab(
  tabId: number,
  rawSettings: AudioSettings,
  tabUrl?: string,
): Promise<{ settings: AudioSettings; status: MediaStatusSnapshot }> {
  const settings = sanitizeAudioSettings(rawSettings);
  const injected = await ensureControllerInjected(tabId);
  let status = emptyStatus();

  if (injected) {
    const res = await sendMessageToTab<MediaStatusSnapshot>(tabId, {
      type: "VOLPITCH_APPLY_SETTINGS",
      settings,
    });
    if (res?.ok && res.data) {
      status = res.data;
    }
  }

  await setTabStoredEntry(tabId, settings, status.abLoop);
  await updateTabBadge(tabId, settings, status.abLoop);

  // If this site is remembered, keep the saved profile in sync
  const host = normalizeHostname(tabUrl);
  if (host) {
    const existingProfile = await getSiteProfile(host);
    if (existingProfile) {
      await saveSiteProfile(host, settings);
    }
  }

  return { settings, status };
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

async function handleGetTabState(requestedTabId?: number): Promise<TabFullStatePayload> {
  const tab = await getTabByIdOrActive(requestedTabId);
  if (!tab || typeof tab.id !== "number") {
    return {
      tabId: -1,
      title: "",
      hostname: null,
      supported: false,
      rememberSite: false,
      settings: cloneDefaultSettings(),
      status: emptyStatus(),
      audioTabs: [],
    };
  }

  const tabId: number = tab.id;
  const supported = isSupportedPageUrl(tab.url);
  const hostname = normalizeHostname(tab.url);
  const siteProfile = hostname ? await getSiteProfile(hostname) : null;
  const stored = await getTabStoredEntry(tabId);

  let settings = stored?.settings ?? siteProfile?.settings ?? cloneDefaultSettings();
  let status = emptyStatus();

  if (supported) {
    const injected = await ensureControllerInjected(tabId);
    if (injected) {
      if (!isDefaultAudioSettings(settings, stored?.abLoop)) {
        const applied = await sendMessageToTab<MediaStatusSnapshot>(tabId, {
          type: "VOLPITCH_APPLY_SETTINGS",
          settings,
        });
        if (applied?.ok && applied.data) status = applied.data;
      } else {
        const polled = await sendMessageToTab<MediaStatusSnapshot>(tabId, {
          type: "VOLPITCH_GET_STATUS",
        });
        if (polled?.ok && polled.data) status = polled.data;
      }
    }
  } else {
    settings = cloneDefaultSettings();
  }

  await updateTabBadge(tabId, settings, status.abLoop);
  const audioTabs = await listAudioTabs(tabId);

  return {
    tabId,
    title: String(tab.title || hostname || ""),
    hostname,
    supported,
    rememberSite: Boolean(siteProfile),
    settings,
    status,
    audioTabs,
  };
}

// ============================================================================
// Auto-Restore Remembered Sites on Navigation (Zero Overhead on Other Sites!)
// ============================================================================
ext?.tabs?.onUpdated?.addListener?.(
  async (tabId: number, changeInfo: { status?: string }, tab: any) => {
    if (changeInfo?.status !== "complete") return;
    if (!tab?.url || !isSupportedPageUrl(tab.url)) return;

    const host = normalizeHostname(tab.url);
    if (!host) return;

    const profile = await getSiteProfile(host);
    if (!profile) {
      // If user navigated away from an adjusted tab to an unremembered site, clear stale badge
      const prev = await getTabStoredEntry(tabId);
      if (prev) {
        await deleteTabStoredEntry(tabId);
        await updateTabBadge(tabId, cloneDefaultSettings(), createEmptyAbLoop());
      }
      return;
    }

    await applySettingsToTab(tabId, profile.settings, tab.url);
  },
);

ext?.tabs?.onRemoved?.addListener?.(async (tabId: number) => {
  await deleteTabStoredEntry(tabId);
});

// ============================================================================
// Keyboard Shortcuts (`volume-up`, `volume-down`, `reset-audio`)
// ============================================================================
ext?.commands?.onCommand?.addListener?.(async (command: string) => {
  const tab = await getTabByIdOrActive();
  if (!tab || typeof tab.id !== "number" || !isSupportedPageUrl(tab.url)) return;

  const tabId: number = tab.id;
  if (command === "reset-audio") {
    await resetTabAudio(tabId, tab.url);
    return;
  }

  if (command === "volume-up" || command === "volume-down") {
    const stored = await getTabStoredEntry(tabId);
    const host = normalizeHostname(tab.url);
    const profile = host ? await getSiteProfile(host) : null;
    const base = stored?.settings ?? profile?.settings ?? cloneDefaultSettings();
    const delta = command === "volume-up" ? 25 : -25;
    const nextVolume = clampVolume(base.volume + delta);
    const nextSettings: AudioSettings = {
      ...base,
      volume: nextVolume,
      muted: nextVolume === 0 ? true : false,
      presetId: "custom",
    };
    await applySettingsToTab(tabId, nextSettings, tab.url);
  }
});

// ============================================================================
// Runtime Message Router (Popup <-> Background)
// ============================================================================
ext?.runtime?.onMessage?.addListener?.(
  (
    message: RuntimeMessage,
    _sender: unknown,
    sendResponse: (res: RuntimeResponse) => void,
  ) => {
    if (!message || typeof message !== "object" || typeof message.type !== "string") {
      return false;
    }
    if (!message.type.startsWith("VOLPITCH_BG_")) {
      return false;
    }

    (async () => {
      try {
        switch (message.type) {
          case "VOLPITCH_BG_GET_TAB_STATE": {
            const payload = await handleGetTabState(message.tabId);
            sendResponse({ ok: true, data: payload });
            return;
          }

          case "VOLPITCH_BG_UPDATE_SETTINGS": {
            const tab = await getTabByIdOrActive(message.tabId);
            const result = await applySettingsToTab(message.tabId, message.settings, tab?.url);
            sendResponse({ ok: true, data: result });
            return;
          }

          case "VOLPITCH_BG_RESET_TAB": {
            const tab = await getTabByIdOrActive(message.tabId);
            const status = await resetTabAudio(message.tabId, tab?.url);
            sendResponse({
              ok: true,
              data: { settings: cloneDefaultSettings(), status },
            });
            return;
          }

          case "VOLPITCH_BG_AB_ACTION": {
            const injected = await ensureControllerInjected(message.tabId);
            let status = emptyStatus();
            if (injected) {
              const res = await sendMessageToTab<MediaStatusSnapshot>(message.tabId, {
                type: "VOLPITCH_AB_ACTION",
                action: message.action as AbLoopAction,
              });
              if (res?.ok && res.data) status = res.data;
            }
            const stored = await getTabStoredEntry(message.tabId);
            const settings = stored?.settings ?? cloneDefaultSettings();
            await setTabStoredEntry(message.tabId, settings, status.abLoop);
            await updateTabBadge(message.tabId, settings, status.abLoop);
            sendResponse({ ok: true, data: status });
            return;
          }

          case "VOLPITCH_BG_POLL_STATUS": {
            const res = await sendMessageToTab<MediaStatusSnapshot>(message.tabId, {
              type: "VOLPITCH_GET_STATUS",
            });
            const status = res?.ok && res.data ? res.data : emptyStatus();
            sendResponse({ ok: true, data: status });
            return;
          }

          case "VOLPITCH_BG_LIST_TABS": {
            const active = await getTabByIdOrActive();
            const list = await listAudioTabs(typeof active?.id === "number" ? active.id : -1);
            sendResponse({ ok: true, data: list });
            return;
          }

          case "VOLPITCH_BG_FOCUS_TAB": {
            const tab = await getTabByIdOrActive(message.tabId);
            if (tab && typeof tab.id === "number") {
              await ext.tabs.update(tab.id, { active: true });
              if (typeof tab.windowId === "number" && ext?.windows?.update) {
                try {
                  await ext.windows.update(tab.windowId, { focused: true });
                } catch {
                  // Android Firefox has no windows.update
                }
              }
            }
            sendResponse({ ok: true });
            return;
          }

          case "VOLPITCH_BG_TOGGLE_TAB_MUTE": {
            const tab = await getTabByIdOrActive(message.tabId);
            if (tab && typeof tab.id === "number") {
              const nextMuted = !Boolean(tab.mutedInfo?.muted);
              await ext.tabs.update(tab.id, { muted: nextMuted });
            }
            const active = await getTabByIdOrActive();
            const list = await listAudioTabs(typeof active?.id === "number" ? active.id : -1);
            sendResponse({ ok: true, data: list });
            return;
          }

          case "VOLPITCH_BG_SET_SITE_REMEMBER": {
            if (message.remember) {
              await saveSiteProfile(message.hostname, message.settings);
            } else {
              await removeSiteProfile(message.hostname);
            }
            sendResponse({ ok: true, data: { remember: message.remember } });
            return;
          }
        }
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

/**
 * VolPitch Per-Site Memory, Preferences Persistence & Security Validation (`src/shared/storage.ts`).
 * Uses `storage.local` with strict schema sanitization, sender verification, and prototype-pollution defense.
 */

import { sanitizeAbLoopState } from "../audio/dsp-math.js";
import { sanitizeAudioSettings } from "./presets.js";
import type { AbLoopState, AudioSettings, SiteProfile, UiPreferences, VolPitchLanguage } from "./types.js";

export const SITE_PROFILES_STORAGE_KEY = "volpitch_site_profiles_v1";
export const UI_PREFS_STORAGE_KEY = "volpitch_ui_prefs_v1";
export const MAX_SAVED_SITES = 250;

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

/**
 * Lightweight FIFO async serial queue to prevent read-modify-write race conditions
 * on extension storage or rapid tab/shortcut mutations.
 */
export interface SerialQueue {
  enqueue<T>(task: () => Promise<T>): Promise<T>;
}

export function createSerialQueue(): SerialQueue {
  let tail: Promise<unknown> = Promise.resolve();
  return {
    enqueue<T>(task: () => Promise<T>): Promise<T> {
      const next = tail.then(task, task);
      tail = next.then(
        () => undefined,
        () => undefined,
      );
      return next;
    },
  };
}

/**
 * Per-key FIFO async queue (e.g. per-tabId serialization) that automatically
 * prunes idle keys once their chain drains so closed tabs never leak memory.
 */
export interface KeyedSerialQueue<K> {
  enqueue<T>(key: K, task: () => Promise<T>): Promise<T>;
  readonly activeKeyCount: number;
}

export function createKeyedSerialQueue<K>(): KeyedSerialQueue<K> {
  const tails = new Map<K, Promise<unknown>>();
  return {
    enqueue<T>(key: K, task: () => Promise<T>): Promise<T> {
      const prev = tails.get(key) ?? Promise.resolve();
      const next = prev.then(task, task);
      const settled = next.then(
        () => undefined,
        () => undefined,
      );
      tails.set(key, settled);
      void settled.finally(() => {
        if (tails.get(key) === settled) {
          tails.delete(key);
        }
      });
      return next;
    },
    get activeKeyCount(): number {
      return tails.size;
    },
  };
}

const siteProfileWriteQueue = createSerialQueue();

/* eslint-disable @typescript-eslint/no-explicit-any */
function getStorageLocal(): any {
  const g = globalThis as Record<string, any>;
  return g.browser?.storage?.local ?? g.chrome?.storage?.local ?? null;
}

export interface RuntimeSenderLike {
  id?: string;
  url?: string;
  tab?: { id?: number };
}

/**
 * Strictly validates that an incoming `runtime.onMessage` sender belongs to this extension.
 * When `requireExtensionPage` is true, also blocks messages originating from arbitrary web tabs.
 */
export function isTrustedRuntimeSender(
  sender: RuntimeSenderLike | null | undefined,
  expectedExtensionId: string | null | undefined,
  requireExtensionPage = false,
): boolean {
  if (!sender || typeof sender !== "object") return false;
  if (expectedExtensionId && sender.id !== expectedExtensionId) {
    return false;
  }
  if (requireExtensionPage) {
    if (sender.url && !/^(?:chrome-extension|moz-extension):\/\//i.test(sender.url)) {
      return false;
    }
  }
  return true;
}

export interface StoredTabSessionEntry {
  settings: AudioSettings;
  abLoop: AbLoopState;
  hostname?: string | null;
  updatedAt: number;
}

/**
 * Sanitizes an untrusted tab-session dictionary loaded from `storage.session` into a safe
 * prototype-pollution-free map containing only valid non-negative integer tab IDs.
 */
export function parseTabSessionMap(raw: unknown): Record<string, StoredTabSessionEntry> {
  const clean: Record<string, StoredTabSessionEntry> = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return clean;
  }

  for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
    if (FORBIDDEN_KEYS.has(key) || !/^\d+$/.test(key)) continue;
    if (!val || typeof val !== "object" || Array.isArray(val)) continue;
    const rec = val as Record<string, unknown>;
    const hostname =
      typeof rec.hostname === "string" ? normalizeHostname(rec.hostname) : null;
    const updatedAt =
      typeof rec.updatedAt === "number" && Number.isFinite(rec.updatedAt)
        ? rec.updatedAt
        : Date.now();
    clean[key] = {
      settings: sanitizeAudioSettings(rec.settings),
      abLoop: sanitizeAbLoopState(rec.abLoop),
      hostname,
      updatedAt,
    };
  }
  return clean;
}

/**
 * Pure helper to remove a closed tab ID from a session map without mutating caller input.
 */
export function removeTabFromSessionMap(
  map: Record<string, StoredTabSessionEntry>,
  tabId: number,
): Record<string, StoredTabSessionEntry> {
  const next: Record<string, StoredTabSessionEntry> = {};
  if (!map || typeof map !== "object") return next;
  const targetKey = String(tabId);
  for (const [k, v] of Object.entries(map)) {
    if (k !== targetKey && !FORBIDDEN_KEYS.has(k)) {
      next[k] = v;
    }
  }
  return next;
}

/**
 * Determines how `tabs.onUpdated` should handle a navigation event on a tab:
 *  - "apply-profile": destination host has a user-remembered profile
 *  - "clear-stale": tab navigated cross-origin away from an adjusted unremembered host
 *  - "reapply-session": same-origin SPA navigation on an already-adjusted tab
 *  - "noop": unremembered ordinary tab (0-byte idle overhead!)
 */
export function classifyTabNavigationTransition(input: {
  previousHostname: string | null | undefined;
  newHostname: string | null;
  hasRememberedProfile: boolean;
  hasActiveSession: boolean;
}): "apply-profile" | "clear-stale" | "reapply-session" | "noop" {
  if (!input.newHostname) {
    return input.hasActiveSession ? "clear-stale" : "noop";
  }
  if (input.hasRememberedProfile) {
    return "apply-profile";
  }
  if (input.hasActiveSession) {
    if (input.previousHostname && input.previousHostname !== input.newHostname) {
      return "clear-stale";
    }
    return "reapply-session";
  }
  return "noop";
}

/**
 * Extracts a normalized hostname from an http(s) URL (or bare hostname), rejecting
 * browser-internal schemes (`chrome:`, `about:`, `edge:`, `moz-extension:`, `file:`).
 */
export function normalizeHostname(urlOrHost: string | null | undefined): string | null {
  if (!urlOrHost || typeof urlOrHost !== "string") return null;
  const trimmed = urlOrHost.trim();
  if (!trimmed) return null;

  try {
    const parsed = trimmed.includes("://") ? new URL(trimmed) : new URL(`https://${trimmed}`);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    const host = parsed.hostname.toLowerCase();
    if (!host || host.length > 253 || FORBIDDEN_KEYS.has(host)) return null;
    if (!/^[a-z0-9.-]+$|^\[[0-9a-f:]+\]$/.test(host)) return null;
    return host;
  } catch {
    return null;
  }
}

export function isSupportedPageUrl(url: string | null | undefined): boolean {
  if (!url || typeof url !== "string") return false;
  return /^https?:\/\//i.test(url.trim());
}

/**
 * Sanitizes an untrusted site-profile dictionary loaded from storage into a safe null-prototype map.
 * Deduplicates case-insensitive hostnames keeping the most recent `updatedAt`, and caps at `MAX_SAVED_SITES`.
 */
export function parseSiteProfilesMap(raw: unknown): Record<string, SiteProfile> {
  const clean: Record<string, SiteProfile> = Object.create(null) as Record<string, SiteProfile>;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return clean;
  }

  const deduped = new Map<string, SiteProfile>();
  for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
    if (FORBIDDEN_KEYS.has(key)) continue;
    const host = normalizeHostname(key);
    if (!host || !val || typeof val !== "object" || Array.isArray(val)) continue;
    const rec = val as Record<string, unknown>;
    const updatedAt =
      typeof rec.updatedAt === "number" && Number.isFinite(rec.updatedAt)
        ? rec.updatedAt
        : Date.now();
    const existing = deduped.get(host);
    if (!existing || updatedAt > existing.updatedAt) {
      deduped.set(host, {
        hostname: host,
        settings: sanitizeAudioSettings(rec.settings),
        updatedAt,
      });
    }
  }

  const entries = Array.from(deduped.values()).sort((a, b) => b.updatedAt - a.updatedAt);
  for (const profile of entries.slice(0, MAX_SAVED_SITES)) {
    clean[profile.hostname] = profile;
  }
  return clean;
}

export function serializeSiteProfilesMap(
  map: Record<string, SiteProfile>,
): Record<string, SiteProfile> {
  const out: Record<string, SiteProfile> = {};
  if (!map || typeof map !== "object" || Array.isArray(map)) {
    return out;
  }
  const deduped = new Map<string, SiteProfile>();
  for (const p of Object.values(map)) {
    if (!p || typeof p !== "object" || Array.isArray(p)) continue;
    const host = normalizeHostname(p.hostname);
    if (!host || FORBIDDEN_KEYS.has(host)) continue;
    const updatedAt =
      typeof p.updatedAt === "number" && Number.isFinite(p.updatedAt)
        ? p.updatedAt
        : Date.now();
    const existing = deduped.get(host);
    if (!existing || updatedAt > existing.updatedAt) {
      deduped.set(host, {
        hostname: host,
        settings: sanitizeAudioSettings(p.settings),
        updatedAt,
      });
    }
  }
  const list = Array.from(deduped.values())
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, MAX_SAVED_SITES);
  for (const item of list) {
    out[item.hostname] = item;
  }
  return out;
}

export async function loadAllSiteProfiles(): Promise<Record<string, SiteProfile>> {
  const area = getStorageLocal();
  if (!area?.get) return Object.create(null) as Record<string, SiteProfile>;
  try {
    const res = await area.get(SITE_PROFILES_STORAGE_KEY);
    return parseSiteProfilesMap(res?.[SITE_PROFILES_STORAGE_KEY]);
  } catch {
    return Object.create(null) as Record<string, SiteProfile>;
  }
}

export async function getSiteProfile(hostname: string): Promise<SiteProfile | null> {
  const host = normalizeHostname(hostname);
  if (!host) return null;
  const all = await loadAllSiteProfiles();
  return Object.prototype.hasOwnProperty.call(all, host) ? all[host] ?? null : null;
}

export async function saveSiteProfile(
  hostname: string,
  settings: AudioSettings,
): Promise<SiteProfile | null> {
  const host = normalizeHostname(hostname);
  if (!host) return null;
  return siteProfileWriteQueue.enqueue(async () => {
    const area = getStorageLocal();
    const all = await loadAllSiteProfiles();
    const profile: SiteProfile = {
      hostname: host,
      settings: sanitizeAudioSettings(settings),
      updatedAt: Date.now(),
    };
    all[host] = profile;
    if (area?.set) {
      await area.set({ [SITE_PROFILES_STORAGE_KEY]: serializeSiteProfilesMap(all) });
    }
    return profile;
  });
}

export async function removeSiteProfile(hostname: string): Promise<void> {
  const host = normalizeHostname(hostname);
  if (!host) return;
  return siteProfileWriteQueue.enqueue(async () => {
    const area = getStorageLocal();
    const all = await loadAllSiteProfiles();
    if (Object.prototype.hasOwnProperty.call(all, host)) {
      delete all[host];
      if (area?.set) {
        await area.set({ [SITE_PROFILES_STORAGE_KEY]: serializeSiteProfilesMap(all) });
      }
    }
  });
}

export async function loadUiPreferences(defaultLang: VolPitchLanguage): Promise<UiPreferences> {
  const fallback: UiPreferences = {
    language: defaultLang,
    theme: "auto",
    eqExpanded: false,
    abExpanded: false,
  };
  const area = getStorageLocal();
  if (!area?.get) return fallback;
  try {
    const res = await area.get(UI_PREFS_STORAGE_KEY);
    const raw = res?.[UI_PREFS_STORAGE_KEY];
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return fallback;
    const obj = raw as Record<string, unknown>;
    return {
      language: obj.language === "zh-CN" || obj.language === "en" ? obj.language : defaultLang,
      theme:
        obj.theme === "light" || obj.theme === "dark" || obj.theme === "auto"
          ? obj.theme
          : "auto",
      eqExpanded: Boolean(obj.eqExpanded),
      abExpanded: Boolean(obj.abExpanded),
    };
  } catch {
    return fallback;
  }
}

export async function saveUiPreferences(prefs: UiPreferences): Promise<void> {
  const area = getStorageLocal();
  if (!area?.set) return;
  try {
    await area.set({ [UI_PREFS_STORAGE_KEY]: prefs });
  } catch {
    // ignore storage quota errors
  }
}

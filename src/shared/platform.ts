/**
 * VolPitch Cross-Browser Platform Wrapper, 3-State Theme & EN / zh-CN Localization
 * (`src/shared/platform.ts`).
 */

import type {
  MediaStatusSnapshot,
  PresetId,
  RuntimeMessage,
  RuntimeResponse,
  ThemePreference,
  VolPitchLanguage,
} from "./types.js";

/* eslint-disable @typescript-eslint/no-explicit-any */
const g = globalThis as Record<string, any>;

export const ext: any = g.browser ?? g.chrome ?? null;

export const HOST_ORIGINS = ["http://*/*", "https://*/*"];

/**
 * Requests host permissions SYNCHRONOUSLY inside a user click gesture (no `await` before calling!).
 */
export function requestHostPermissionsSync(): Promise<boolean> {
  const api = g.browser?.permissions ?? g.chrome?.permissions;
  if (!api?.request) {
    return Promise.resolve(true);
  }
  try {
    return Promise.resolve(api.request({ origins: HOST_ORIGINS })).then(Boolean, () => false);
  } catch {
    return Promise.resolve(false);
  }
}

export function detectDefaultLanguage(): VolPitchLanguage {
  try {
    const uiLang =
      g.browser?.i18n?.getUILanguage?.() ??
      g.chrome?.i18n?.getUILanguage?.() ??
      (typeof navigator !== "undefined" ? navigator.language : "en");
    if (typeof uiLang === "string" && /^zh/i.test(uiLang)) {
      return "zh-CN";
    }
  } catch {
    // ignore
  }
  return "en";
}

export function normalizeThemePreference(raw: unknown): ThemePreference {
  if (raw === "light" || raw === "dark" || raw === "auto") return raw;
  return "auto";
}

export function cycleThemePreference(current: ThemePreference): ThemePreference {
  if (current === "auto") return "light";
  if (current === "light") return "dark";
  return "auto";
}

export function applyThemeToDocument(
  theme: ThemePreference,
  doc: Document | undefined = typeof document !== "undefined" ? document : undefined,
): void {
  if (!doc?.documentElement) return;
  const root = doc.documentElement;
  const meta = doc.querySelector('meta[name="color-scheme"]');
  if (theme === "light") {
    root.setAttribute("data-theme", "light");
    if (meta) meta.setAttribute("content", "light");
  } else if (theme === "dark") {
    root.setAttribute("data-theme", "dark");
    if (meta) meta.setAttribute("content", "dark");
  } else {
    root.removeAttribute("data-theme");
    if (meta) meta.setAttribute("content", "light dark");
  }
}

export function formatThemeButtonLabel(
  lang: VolPitchLanguage,
  theme: ThemePreference,
): { text: string; ariaLabel: string } {
  const icon = theme === "light" ? "☀" : theme === "dark" ? "☾" : "◐";
  const word =
    theme === "light"
      ? uiText(lang, "themeLight")
      : theme === "dark"
        ? uiText(lang, "themeDark")
        : uiText(lang, "themeAuto");
  const ariaLabel =
    lang === "zh-CN" ? `外观主题：${word}（点击切换）` : `Theme: ${word} (click to switch)`;
  return { text: icon, ariaLabel };
}

export async function sendRuntimeMessage<T = unknown>(
  message: RuntimeMessage,
): Promise<RuntimeResponse<T>> {
  const api = g.browser?.runtime ?? g.chrome?.runtime;
  if (!api?.sendMessage) {
    return { ok: false, error: "Extension runtime unavailable" };
  }
  try {
    const res = await api.sendMessage(message);
    return (res as RuntimeResponse<T>) ?? { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

const UI_STRINGS: Record<VolPitchLanguage, Record<string, string>> = {
  en: {
    brandTitle: "VolPitch",
    brandBadge: "Local DSP",
    volumeLabel: "Volume Boost",
    mute: "Mute",
    unmute: "Unmute",
    resetAll: "Reset",
    resetAllTitle: "Reset volume, pitch, speed, EQ & A-B loop (R)",
    pitchLabel: "Pitch Shift",
    pitchBypass: "Bypass (0 ms)",
    pitchActive: "4-Phase Hann",
    semitoneUnit: "st",
    centsLabel: "Fine Tune",
    centsUnit: "¢",
    octaveDown: "-1 Oct",
    octaveUp: "+1 Oct",
    speedLabel: "Playback Speed",
    speedPreservesPitch: "Pitch kept",
    presetsLabel: "Presets",
    preset_flat: "Flat",
    preset_voice: "Voice",
    preset_bass: "Bass",
    preset_night: "Night",
    preset_practice: "0.75×",
    eqDrawerTitle: "3-Band EQ",
    eqBass: "Bass 120Hz",
    eqMid: "Mid 1kHz",
    eqTreble: "Treble 6kHz",
    monoToggle: "Mono Mix",
    limiterToggle: "Soft Limiter (Anti-Clip)",
    abDrawerTitle: "A–B Loop",
    abSetA: "Set A",
    abSetB: "Set B",
    abToggleOn: "Loop On",
    abToggleOff: "Loop Off",
    abJumpA: "Jump A",
    abClear: "Clear",
    abLoops: "Loops",
    abLiveStream: "Live stream — A–B loop unavailable",
    abLiveBadge: "LIVE",
    audioTabsTitle: "Active Audio Tabs",
    audioTabsEmpty: "No other tabs playing",
    rememberSite: "Remember site",
    grantHostPerm: "Grant Site Access",
    hostPermNotice: "Site audio access is currently off. Click Grant Site Access to enable local boosting & pitch shift.",
    unsupportedPage: "Browser-internal pages cannot run audio processing. Switch to any website with video or audio.",
    noMediaDetected: "No audio or video playing yet — VolPitch attaches automatically on play.",
    corsWarning: "Protected cross-origin audio: speed & A–B loop stay active; boost/pitch paused so audio is never muted.",
    meterIdle: "Silent",
    meterDirect: "Direct",
    meterStandby: "Standby",
    meterClip: "CLIP",
    statusResetDone: "Reset to flat default.",
    statusSavedSite: "Saved for",
    statusForgotSite: "Cleared for",
    shortcutHint: "R reset",
    themeAuto: "Auto",
    themeLight: "Light",
    themeDark: "Dark",
  },
  "zh-CN": {
    brandTitle: "VolPitch 音扬",
    brandBadge: "本地零外联",
    volumeLabel: "音量放大",
    mute: "静音",
    unmute: "取消静音",
    resetAll: "复位",
    resetAllTitle: "一键复位音量、音高、倍速、均衡器与 A-B 循环（R）",
    pitchLabel: "实时升降调",
    pitchBypass: "直通 (0 ms)",
    pitchActive: "4相汉宁变调",
    semitoneUnit: "半音",
    centsLabel: "音分微调",
    centsUnit: "¢",
    octaveDown: "-1八度",
    octaveUp: "+1八度",
    speedLabel: "播放倍速",
    speedPreservesPitch: "变速不变调",
    presetsLabel: "音效预设",
    preset_flat: "原声",
    preset_voice: "人声",
    preset_bass: "重低音",
    preset_night: "夜间",
    preset_practice: "0.75×",
    eqDrawerTitle: "3 段均衡器",
    eqBass: "低频 120Hz",
    eqMid: "中频 1kHz",
    eqTreble: "高频 6kHz",
    monoToggle: "单声道混缩",
    limiterToggle: "软限幅防爆音",
    abDrawerTitle: "A–B 循环",
    abSetA: "设 A 点",
    abSetB: "设 B 点",
    abToggleOn: "循环中",
    abToggleOff: "开循环",
    abJumpA: "跳回 A",
    abClear: "清除",
    abLoops: "已循环",
    abLiveStream: "当前为直播流，暂不支持 A–B 循环",
    abLiveBadge: "直播流",
    audioTabsTitle: "发声标签页",
    audioTabsEmpty: "暂无其他发声标签页",
    rememberSite: "记住此站点",
    grantHostPerm: "授予页面权限",
    hostPermNotice: "网页访问权限已关闭，请点击右侧按钮重新授权以启用本地音量放大与变调。",
    unsupportedPage: "浏览器内置页面不支持音频增强，请切换到任意视频、音乐或网课网页。",
    noMediaDetected: "当前页暂未播放音视频，开始播放后音扬会自动接管。",
    corsWarning: "检测到受跨域限制的外链音频：倍速与 A-B 循环正常可用，暂停增益/变调以防静音。",
    meterIdle: "静音",
    meterDirect: "直通",
    meterStandby: "待激活",
    meterClip: "削波",
    statusResetDone: "已复位为原声直通。",
    statusSavedSite: "已记住站点：",
    statusForgotSite: "已取消记住：",
    shortcutHint: "R 复位",
    themeAuto: "自动",
    themeLight: "浅色",
    themeDark: "深色",
  },
};

export function uiText(lang: VolPitchLanguage, key: string): string {
  return UI_STRINGS[lang]?.[key] ?? UI_STRINGS.en[key] ?? key;
}

export function presetLabel(lang: VolPitchLanguage, id: PresetId): string {
  return uiText(lang, `preset_${id}`);
}

export type VuMeterMode = "clip" | "active" | "direct" | "standby" | "idle";

export interface VuMeterReadout {
  mode: VuMeterMode;
  text: string;
  clip: boolean;
}

/**
 * Resolves the honest VU meter label & visual mode so playing media in lazy zero-hijack
 * passthrough or CORS-degraded mode clearly shows "Direct / 直通" instead of falsely showing "Silent / 静音".
 */
export function formatVuMeterReadout(
  status: Pick<MediaStatusSnapshot, "meter" | "playing" | "audioContextState" | "corsDegraded">,
  lang: VolPitchLanguage,
): VuMeterReadout {
  if (status.meter.clipping) {
    return { mode: "clip", text: uiText(lang, "meterClip"), clip: true };
  }
  if (status.meter.active) {
    return { mode: "active", text: `${status.meter.db.toFixed(1)} dB`, clip: false };
  }
  if (
    status.playing &&
    (status.audioContextState === "uninitialized" || status.corsDegraded)
  ) {
    return { mode: "direct", text: uiText(lang, "meterDirect"), clip: false };
  }
  if (status.playing && status.audioContextState === "suspended") {
    return { mode: "standby", text: uiText(lang, "meterStandby"), clip: false };
  }
  return { mode: "idle", text: uiText(lang, "meterIdle"), clip: false };
}

export interface VolumeDisplayState {
  sliderMax: string;
  effectiveVolume: number;
  boost: "high" | "normal";
  isMutedVisual: boolean;
}

/**
 * Resolves honest volume slider range and display values, capping at 100% when DSP boost
 * is blocked by cross-origin CORS protection.
 */
export function resolveVolumeDisplay(
  volume: number,
  muted: boolean,
  dspBlockedByCors: boolean,
): VolumeDisplayState {
  const safeVol = Number.isFinite(volume) ? Math.max(0, Math.min(600, Math.round(volume))) : 100;
  const effectiveVolume = dspBlockedByCors ? Math.min(100, safeVol) : safeVol;
  return {
    sliderMax: dspBlockedByCors ? "100" : "600",
    effectiveVolume,
    boost: !dspBlockedByCors && effectiveVolume > 200 ? "high" : "normal",
    isMutedVisual: muted || effectiveVolume === 0,
  };
}

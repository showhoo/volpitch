/**
 * VolPitch Popup Workbench Controller (`src/ui/popup.ts`).
 *
 * Compact, zero-innerHTML audio control panel (<= 565px idle height for Chrome's 600px ceiling;
 * responsive down to 320px for Firefox Android 142+). Features live Canvas VU meter,
 * 0–600% volume booster, 4-phase Hann pitch shifter, tempo control, 5 presets, 3-band EQ,
 * A-B practice loop with visual progress timeline & live-stream guard, smart auto-collapsing
 * active audio tabs bar, Firefox MV3 host-permission recovery, per-site memory, 3-state theme,
 * and instant EN / zh-CN toggle.
 */

import {
  clampCents,
  clampEqGain,
  clampSemitones,
  clampSpeed,
  clampVolume,
  createEmptyAbLoop,
  formatTimeSec,
} from "../audio/dsp-math.js";
import { clearChildren, el, ICONS, svgIcon } from "../shared/dom.js";
import {
  applyThemeToDocument,
  cycleThemePreference,
  detectDefaultLanguage,
  formatThemeButtonLabel,
  formatVuMeterReadout,
  presetLabel,
  requestHostPermissionsSync,
  resolveVolumeDisplay,
  sendRuntimeMessage,
  uiText,
} from "../shared/platform.js";
import { applyPreset, cloneDefaultSettings, formatBadgeState } from "../shared/presets.js";
import { loadUiPreferences, saveUiPreferences } from "../shared/storage.js";
import type {
  AbLoopAction,
  AudioSettings,
  MediaStatusSnapshot,
  PresetId,
  TabAudioSummary,
  TabFullStatePayload,
  UiPreferences,
} from "../shared/types.js";

const PRESET_ORDER: PresetId[] = ["flat", "voice", "bass", "night", "practice"];

function byId<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing DOM element #${id}`);
  return node as T;
}

function syncSliderCssVars(slider: HTMLInputElement, valueText?: string): void {
  slider.style.setProperty("--attr-min", slider.min || "0");
  slider.style.setProperty("--attr-max", slider.max || "100");
  slider.style.setProperty("--control-value", slider.value);
  if (valueText !== undefined) {
    slider.setAttribute("aria-valuetext", valueText);
  }
}

class VolPitchPopupApp {
  private prefs: UiPreferences = {
    language: detectDefaultLanguage(),
    theme: "auto",
    eqExpanded: false,
    abExpanded: false,
  };

  private tabId = -1;
  private hostname: string | null = null;
  private supported = true;
  private hostPermissionMissing = false;
  private rememberSite = false;
  private settings: AudioSettings = cloneDefaultSettings();
  private status: MediaStatusSnapshot = {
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
  private audioTabs: TabAudioSummary[] = [];

  private peakHold = 0;
  private peakHoldFrames = 0;
  private pollTimer: number | null = null;
  private pollInFlight = false;
  private pushDebounceTimer: number | null = null;
  private statusClearTimer: number | null = null;
  private settingsSeq = 0;
  private refreshSeq = 0;
  private rememberSeq = 0;

  // Cached DOM references
  private readonly brandTitle = byId<HTMLSpanElement>("brand-title");
  private readonly brandBadge = byId<HTMLSpanElement>("brand-badge");
  private readonly themeBtn = byId<HTMLButtonElement>("theme-btn");
  private readonly langBtn = byId<HTMLButtonElement>("lang-btn");
  private readonly resetBtn = byId<HTMLButtonElement>("reset-btn");
  private readonly noticeBanner = byId<HTMLDivElement>("notice-banner");
  private readonly noticeText = byId<HTMLSpanElement>("notice-text");
  private readonly grantPermBtn = byId<HTMLButtonElement>("grant-perm-btn");
  private readonly vuCanvas = byId<HTMLCanvasElement>("vu-canvas");
  private readonly meterDb = byId<HTMLSpanElement>("meter-db");

  private readonly lblVolume = byId<HTMLLabelElement>("lbl-volume");
  private readonly muteBtn = byId<HTMLButtonElement>("mute-btn");
  private readonly volumeReadout = byId<HTMLOutputElement>("volume-readout");
  private readonly volumeSlider = byId<HTMLInputElement>("volume-slider");
  private readonly volumeQuickRow = byId<HTMLDivElement>("volume-quick-row");

  private readonly lblPitch = byId<HTMLSpanElement>("lbl-pitch");
  private readonly pitchModePill = byId<HTMLSpanElement>("pitch-mode-pill");
  private readonly pitchOctDown = byId<HTMLButtonElement>("pitch-oct-down");
  private readonly pitchSemiDown = byId<HTMLButtonElement>("pitch-semi-down");
  private readonly pitchSemiValue = byId<HTMLButtonElement>("pitch-semi-value");
  private readonly pitchSemiUp = byId<HTMLButtonElement>("pitch-semi-up");
  private readonly pitchOctUp = byId<HTMLButtonElement>("pitch-oct-up");
  private readonly lblCents = byId<HTMLLabelElement>("lbl-cents");
  private readonly centsSlider = byId<HTMLInputElement>("cents-slider");
  private readonly centsReadout = byId<HTMLButtonElement>("cents-readout");

  private readonly lblSpeed = byId<HTMLLabelElement>("lbl-speed");
  private readonly speedPitchChip = byId<HTMLSpanElement>("speed-pitch-chip");
  private readonly speedReadout = byId<HTMLOutputElement>("speed-readout");
  private readonly speedSlider = byId<HTMLInputElement>("speed-slider");
  private readonly speedQuickRow = byId<HTMLDivElement>("speed-quick-row");

  private readonly lblPresets = byId<HTMLSpanElement>("lbl-presets");
  private readonly presetsRow = byId<HTMLDivElement>("presets-row");

  private readonly eqDrawer = byId<HTMLDetailsElement>("eq-drawer");
  private readonly lblEqDrawer = byId<HTMLSpanElement>("lbl-eq-drawer");
  private readonly eqSummaryBadge = byId<HTMLSpanElement>("eq-summary-badge");
  private readonly lblEqBass = byId<HTMLLabelElement>("lbl-eq-bass");
  private readonly lblEqMid = byId<HTMLLabelElement>("lbl-eq-mid");
  private readonly lblEqTreble = byId<HTMLLabelElement>("lbl-eq-treble");
  private readonly eqBassSlider = byId<HTMLInputElement>("eq-bass");
  private readonly eqMidSlider = byId<HTMLInputElement>("eq-mid");
  private readonly eqTrebleSlider = byId<HTMLInputElement>("eq-treble");
  private readonly valEqBass = byId<HTMLOutputElement>("val-eq-bass");
  private readonly valEqMid = byId<HTMLOutputElement>("val-eq-mid");
  private readonly valEqTreble = byId<HTMLOutputElement>("val-eq-treble");
  private readonly chkMono = byId<HTMLInputElement>("chk-mono");
  private readonly lblMono = byId<HTMLSpanElement>("lbl-mono");
  private readonly chkLimiter = byId<HTMLInputElement>("chk-limiter");
  private readonly lblLimiter = byId<HTMLSpanElement>("lbl-limiter");

  private readonly abDrawer = byId<HTMLDetailsElement>("ab-drawer");
  private readonly lblAbDrawer = byId<HTMLSpanElement>("lbl-ab-drawer");
  private readonly abSummaryBadge = byId<HTMLSpanElement>("ab-summary-badge");
  private readonly abRangeBar = byId<HTMLDivElement>("ab-range-bar");
  private readonly abMarkerA = byId<HTMLDivElement>("ab-marker-a");
  private readonly abMarkerB = byId<HTMLDivElement>("ab-marker-b");
  private readonly abPlayhead = byId<HTMLDivElement>("ab-playhead");
  private readonly abTimeReadout = byId<HTMLSpanElement>("ab-time-readout");
  private readonly abLoopCount = byId<HTMLSpanElement>("ab-loop-count");
  private readonly abSetA = byId<HTMLButtonElement>("ab-set-a");
  private readonly abSetB = byId<HTMLButtonElement>("ab-set-b");
  private readonly abToggle = byId<HTMLButtonElement>("ab-toggle");
  private readonly abJumpA = byId<HTMLButtonElement>("ab-jump-a");
  private readonly abClear = byId<HTMLButtonElement>("ab-clear");
  private readonly abAMinus = byId<HTMLButtonElement>("ab-a-minus");
  private readonly abAPlus = byId<HTMLButtonElement>("ab-a-plus");
  private readonly abBMinus = byId<HTMLButtonElement>("ab-b-minus");
  private readonly abBPlus = byId<HTMLButtonElement>("ab-b-plus");

  private readonly audioTabsCard = byId<HTMLElement>("audio-tabs-card");
  private readonly audioTabsCount = byId<HTMLSpanElement>("audio-tabs-count");
  private readonly lblAudioTabs = byId<HTMLSpanElement>("lbl-audio-tabs");
  private readonly audioTabsList = byId<HTMLUListElement>("audio-tabs-list");
  private readonly chkRememberSite = byId<HTMLInputElement>("chk-remember-site");
  private readonly lblRememberSite = byId<HTMLSpanElement>("lbl-remember-site");
  private readonly siteHostnamePill = byId<HTMLSpanElement>("site-hostname-pill");
  private readonly liveStatus = byId<HTMLDivElement>("live-status");
  private readonly shortcutHint = byId<HTMLSpanElement>("shortcut-hint");

  async init(): Promise<void> {
    this.prefs = await loadUiPreferences(detectDefaultLanguage());
    applyThemeToDocument(this.prefs.theme);
    this.eqDrawer.open = this.prefs.eqExpanded;
    this.abDrawer.open = this.prefs.abExpanded;

    const rawTabParam = new URLSearchParams(window.location.search).get("tabId");
    const parsedTabId =
      rawTabParam && /^\d+$/.test(rawTabParam) ? Number.parseInt(rawTabParam, 10) : undefined;

    this.bindEvents();
    this.renderLocalizedChrome();
    await this.refreshState(parsedTabId);
    this.startPolling();
  }

  private t(key: string): string {
    return uiText(this.prefs.language, key);
  }

  private setLiveStatus(text: string): void {
    this.liveStatus.textContent = text;
    if (this.statusClearTimer !== null) {
      window.clearTimeout(this.statusClearTimer);
    }
    if (text) {
      this.statusClearTimer = window.setTimeout(() => {
        this.liveStatus.textContent = "";
        this.statusClearTimer = null;
      }, 2800);
    }
  }

  private bindEvents(): void {
    this.themeBtn.addEventListener("click", async () => {
      this.prefs.theme = cycleThemePreference(this.prefs.theme);
      applyThemeToDocument(this.prefs.theme);
      this.renderLocalizedChrome();
      this.drawVuMeter();
      await saveUiPreferences(this.prefs);
    });

    this.langBtn.addEventListener("click", async () => {
      this.prefs.language = this.prefs.language === "en" ? "zh-CN" : "en";
      this.renderLocalizedChrome();
      this.renderControls();
      this.renderAudioTabs();
      this.drawVuMeter();
      await saveUiPreferences(this.prefs);
    });

    // Synchronous user-gesture call (zero await before permissions.request!)
    this.grantPermBtn.addEventListener("click", () => {
      const reqPromise = requestHostPermissionsSync();
      void reqPromise.then(async (granted) => {
        if (granted) {
          await this.refreshState(this.tabId >= 0 ? this.tabId : undefined);
        }
      });
    });

    this.resetBtn.addEventListener("click", () => {
      void this.handleResetAll();
    });

    this.muteBtn.addEventListener("click", () => {
      this.updateSettings({ muted: !this.settings.muted, presetId: "custom" }, true);
    });

    this.volumeSlider.addEventListener("input", () => {
      const rawVol = clampVolume(Number(this.volumeSlider.value));
      const vol = this.status.corsDegraded ? Math.min(100, rawVol) : rawVol;
      this.updateSettings({ volume: vol, muted: vol === 0, presetId: "custom" }, false);
    });

    this.volumeQuickRow.addEventListener("click", (ev) => {
      const btn = (ev.target as HTMLElement | null)?.closest<HTMLButtonElement>("button[data-vol]");
      if (!btn || btn.disabled) return;
      const rawVol = clampVolume(Number(btn.dataset.vol));
      const vol = this.status.corsDegraded ? Math.min(100, rawVol) : rawVol;
      this.updateSettings({ volume: vol, muted: false, presetId: "custom" }, true);
    });

    this.pitchOctDown.addEventListener("click", () => {
      this.updateSettings(
        { semitones: clampSemitones(this.settings.semitones - 12), presetId: "custom" },
        true,
      );
    });
    this.pitchSemiDown.addEventListener("click", () => {
      this.updateSettings(
        { semitones: clampSemitones(this.settings.semitones - 1), presetId: "custom" },
        true,
      );
    });
    this.pitchSemiValue.addEventListener("click", () => {
      this.updateSettings({ semitones: 0, presetId: "custom" }, true);
    });
    this.pitchSemiUp.addEventListener("click", () => {
      this.updateSettings(
        { semitones: clampSemitones(this.settings.semitones + 1), presetId: "custom" },
        true,
      );
    });
    this.pitchOctUp.addEventListener("click", () => {
      this.updateSettings(
        { semitones: clampSemitones(this.settings.semitones + 12), presetId: "custom" },
        true,
      );
    });

    this.centsSlider.addEventListener("input", () => {
      const cents = clampCents(Number(this.centsSlider.value));
      this.updateSettings({ cents, presetId: "custom" }, false);
    });
    this.centsReadout.addEventListener("click", () => {
      this.updateSettings({ cents: 0, presetId: "custom" }, true);
    });

    this.speedSlider.addEventListener("input", () => {
      const speed = clampSpeed(Number(this.speedSlider.value));
      this.updateSettings({ speed, presetId: "custom" }, false);
    });
    this.speedQuickRow.addEventListener("click", (ev) => {
      const btn = (ev.target as HTMLElement | null)?.closest<HTMLButtonElement>(
        "button[data-speed]",
      );
      if (!btn) return;
      const speed = clampSpeed(Number(btn.dataset.speed));
      this.updateSettings({ speed, presetId: "custom" }, true);
    });

    const onEqInput = () => {
      this.updateSettings(
        {
          eq: {
            bass: clampEqGain(Number(this.eqBassSlider.value)),
            mid: clampEqGain(Number(this.eqMidSlider.value)),
            treble: clampEqGain(Number(this.eqTrebleSlider.value)),
          },
          presetId: "custom",
        },
        false,
      );
    };
    this.eqBassSlider.addEventListener("input", onEqInput);
    this.eqMidSlider.addEventListener("input", onEqInput);
    this.eqTrebleSlider.addEventListener("input", onEqInput);

    this.chkMono.addEventListener("change", () => {
      this.updateSettings({ mono: this.chkMono.checked, presetId: "custom" }, true);
    });
    this.chkLimiter.addEventListener("change", () => {
      this.updateSettings({ limiter: this.chkLimiter.checked, presetId: "custom" }, true);
    });

    this.eqDrawer.addEventListener("toggle", () => {
      this.prefs.eqExpanded = this.eqDrawer.open;
      void saveUiPreferences(this.prefs);
    });
    this.abDrawer.addEventListener("toggle", () => {
      this.prefs.abExpanded = this.abDrawer.open;
      void saveUiPreferences(this.prefs);
    });

    this.abSetA.addEventListener("click", () => void this.dispatchAbAction({ kind: "set-a" }));
    this.abSetB.addEventListener("click", () => void this.dispatchAbAction({ kind: "set-b" }));
    this.abToggle.addEventListener("click", () => void this.dispatchAbAction({ kind: "toggle" }));
    this.abJumpA.addEventListener("click", () => void this.dispatchAbAction({ kind: "jump-a" }));
    this.abClear.addEventListener("click", () => void this.dispatchAbAction({ kind: "clear" }));
    this.abAMinus.addEventListener(
      "click",
      () => void this.dispatchAbAction({ kind: "nudge-a", deltaSec: -0.5 }),
    );
    this.abAPlus.addEventListener(
      "click",
      () => void this.dispatchAbAction({ kind: "nudge-a", deltaSec: 0.5 }),
    );
    this.abBMinus.addEventListener(
      "click",
      () => void this.dispatchAbAction({ kind: "nudge-b", deltaSec: -0.5 }),
    );
    this.abBPlus.addEventListener(
      "click",
      () => void this.dispatchAbAction({ kind: "nudge-b", deltaSec: 0.5 }),
    );

    this.chkRememberSite.addEventListener("change", async () => {
      if (!this.hostname || this.tabId < 0) return;
      const remember = this.chkRememberSite.checked;
      const targetTabId = this.tabId;
      const targetHost = this.hostname;
      const seq = ++this.rememberSeq;
      this.rememberSite = remember;
      await this.flushPendingSettings();
      if (seq !== this.rememberSeq || this.tabId !== targetTabId) return;
      await sendRuntimeMessage({
        type: "VOLPITCH_BG_SET_SITE_REMEMBER",
        tabId: targetTabId,
        hostname: targetHost,
        remember,
        settings: this.settings,
      });
      if (seq === this.rememberSeq && this.tabId === targetTabId) {
        this.setLiveStatus(
          `${remember ? this.t("statusSavedSite") : this.t("statusForgotSite")} ${targetHost}`,
        );
      }
    });

    // Global keyboard shortcuts inside popup: R = reset all, ArrowUp/ArrowDown when not focused on slider = ±10% volume
    document.addEventListener("keydown", (ev) => {
      if (ev.altKey || ev.ctrlKey || ev.metaKey) return;
      const target = ev.target as HTMLElement | null;
      const tag = target?.tagName;
      if (tag === "TEXTAREA" || (tag === "INPUT" && (target as HTMLInputElement).type !== "checkbox")) {
        if (ev.key === "r" || ev.key === "R") {
          // Allow R reset even when focused on a range slider!
          if (tag === "INPUT" && (target as HTMLInputElement).type === "range") {
            ev.preventDefault();
            void this.handleResetAll();
          }
        }
        return;
      }
      if (ev.key === "r" || ev.key === "R") {
        ev.preventDefault();
        void this.handleResetAll();
      } else if ((ev.key === "ArrowUp" || ev.key === "ArrowDown") && this.supported && !this.hostPermissionMissing) {
        ev.preventDefault();
        const delta = ev.key === "ArrowUp" ? 10 : -10;
        const baseVol = this.status.corsDegraded
          ? Math.min(100, this.settings.volume)
          : this.settings.volume;
        const rawNext = clampVolume(baseVol + delta);
        const nextVol = this.status.corsDegraded ? Math.min(100, rawNext) : rawNext;
        this.updateSettings({ volume: nextVol, muted: nextVol === 0, presetId: "custom" }, true);
      }
    });

    // Clean up all timers on pagehide and pause/resume polling cleanly on visibilitychange
    window.addEventListener("pagehide", () => {
      this.cleanupTimers(true);
    });

    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") {
        this.cleanupTimers(true);
      } else {
        this.drawVuMeter();
        this.startPolling();
      }
    });

    window.addEventListener("resize", () => {
      this.drawVuMeter();
    });
  }

  private renderLocalizedChrome(): void {
    document.documentElement.lang = this.prefs.language === "zh-CN" ? "zh-CN" : "en";
    this.brandTitle.textContent = this.t("brandTitle");
    this.brandBadge.textContent = this.t("brandBadge");

    const themeVisual = formatThemeButtonLabel(this.prefs.language, this.prefs.theme);
    this.themeBtn.textContent = themeVisual.text;
    this.themeBtn.setAttribute("aria-label", themeVisual.ariaLabel);
    this.themeBtn.title = themeVisual.ariaLabel;

    this.langBtn.textContent = this.prefs.language === "zh-CN" ? "中" : "EN";
    this.langBtn.title = this.prefs.language === "zh-CN" ? "Switch to English" : "切换为简体中文";

    this.resetBtn.textContent = this.t("resetAll");
    this.resetBtn.title = this.t("resetAllTitle");
    this.grantPermBtn.textContent = this.t("grantHostPerm");

    this.lblVolume.textContent = this.t("volumeLabel");
    this.lblPitch.textContent = this.t("pitchLabel");
    this.pitchOctDown.textContent = this.t("octaveDown");
    this.pitchOctUp.textContent = this.t("octaveUp");
    this.lblCents.textContent = this.t("centsLabel");
    this.lblSpeed.textContent = this.t("speedLabel");
    this.speedPitchChip.textContent = this.t("speedPreservesPitch");
    this.lblPresets.textContent = this.t("presetsLabel");
    this.lblEqDrawer.textContent = this.t("eqDrawerTitle");
    this.lblEqBass.textContent = this.t("eqBass");
    this.lblEqMid.textContent = this.t("eqMid");
    this.lblEqTreble.textContent = this.t("eqTreble");
    this.lblMono.textContent = this.t("monoToggle");
    this.lblLimiter.textContent = this.t("limiterToggle");
    this.lblAbDrawer.textContent = this.t("abDrawerTitle");
    this.abSetA.textContent = this.t("abSetA");
    this.abSetB.textContent = this.t("abSetB");
    this.abJumpA.textContent = this.t("abJumpA");
    this.abClear.textContent = this.t("abClear");
    this.lblAudioTabs.textContent = this.t("audioTabsTitle");
    this.lblRememberSite.textContent = this.t("rememberSite");
    this.shortcutHint.textContent = this.t("shortcutHint");

    this.renderPresetsRow();
  }

  private renderPresetsRow(): void {
    const disabled = !this.supported || this.hostPermissionMissing;
    const dspBlockedByCors = this.status.corsDegraded;
    clearChildren(this.presetsRow);
    for (const id of PRESET_ORDER) {
      const active = this.settings.presetId === id;
      const presetRequiresDsp = id === "voice" || id === "bass" || id === "night";
      const btn = el("button", {
        type: "button",
        className: "chip-btn",
        text: presetLabel(this.prefs.language, id),
        disabled: disabled || (dspBlockedByCors && presetRequiresDsp),
        attrs: { "aria-pressed": String(active) },
        on: {
          click: () => {
            const base = applyPreset(id);
            const next =
              dspBlockedByCors && id === "practice"
                ? { ...base, eq: { bass: 0, mid: 0, treble: 0 } }
                : base;
            this.updateSettings(next, true);
          },
        },
      });
      this.presetsRow.appendChild(btn);
    }
  }

  private renderControls(): void {
    const disabled = !this.supported || this.hostPermissionMissing;
    const dspBlockedByCors = this.status.corsDegraded;

    // Notice banner priority: unsupported page > revoked host perm > CORS protection > subtle no-media hint
    this.grantPermBtn.hidden = true;
    if (!this.supported) {
      this.noticeBanner.hidden = false;
      this.noticeBanner.dataset.tone = "warn";
      this.noticeText.textContent = this.t("unsupportedPage");
    } else if (this.hostPermissionMissing) {
      this.noticeBanner.hidden = false;
      this.noticeBanner.dataset.tone = "warn";
      this.noticeText.textContent = this.t("hostPermNotice");
      this.grantPermBtn.hidden = false;
    } else if (dspBlockedByCors) {
      this.noticeBanner.hidden = false;
      this.noticeBanner.dataset.tone = "warn";
      this.noticeText.textContent = this.t("corsWarning");
    } else if (this.status.mediaCount === 0) {
      this.noticeBanner.hidden = false;
      this.noticeBanner.dataset.tone = "info";
      this.noticeText.textContent = this.t("noMediaDetected");
    } else {
      this.noticeBanner.hidden = true;
    }

    // Volume
    const volDisplay = resolveVolumeDisplay(
      this.settings.volume,
      this.settings.muted,
      dspBlockedByCors,
    );
    this.volumeSlider.disabled = disabled;
    this.volumeSlider.max = volDisplay.sliderMax;
    this.volumeSlider.value = String(volDisplay.effectiveVolume);
    const volText = this.settings.muted ? this.t("mute") : `${volDisplay.effectiveVolume}%`;
    syncSliderCssVars(this.volumeSlider, volText);
    this.volumeSlider.dataset.boost = volDisplay.boost;
    this.volumeReadout.textContent = volText;
    this.volumeReadout.dataset.boost = volDisplay.boost;
    this.volumeReadout.dataset.muted = String(volDisplay.isMutedVisual);

    this.muteBtn.disabled = disabled;
    this.muteBtn.setAttribute("aria-pressed", String(this.settings.muted));
    this.muteBtn.textContent = this.settings.muted ? this.t("unmute") : this.t("mute");

    for (const btn of this.volumeQuickRow.querySelectorAll<HTMLButtonElement>("button[data-vol]")) {
      const volVal = Number(btn.dataset.vol);
      btn.disabled = disabled || (dspBlockedByCors && volVal > 100);
      btn.setAttribute(
        "aria-pressed",
        String(!this.settings.muted && volVal === volDisplay.effectiveVolume),
      );
    }

    // Pitch
    const pitchDisabled = disabled || dspBlockedByCors;
    const pitchShifted = this.settings.semitones !== 0 || this.settings.cents !== 0;
    this.pitchModePill.textContent = pitchShifted ? this.t("pitchActive") : this.t("pitchBypass");
    this.pitchModePill.dataset.active = String(pitchShifted);

    const semiSign = this.settings.semitones > 0 ? "+" : "";
    this.pitchSemiValue.textContent = `${semiSign}${this.settings.semitones} ${this.t("semitoneUnit")}`;
    this.pitchOctDown.disabled = pitchDisabled || this.settings.semitones <= -12;
    this.pitchSemiDown.disabled = pitchDisabled || this.settings.semitones <= -12;
    this.pitchSemiValue.disabled = pitchDisabled;
    this.pitchSemiUp.disabled = pitchDisabled || this.settings.semitones >= 12;
    this.pitchOctUp.disabled = pitchDisabled || this.settings.semitones >= 12;

    this.centsSlider.disabled = pitchDisabled;
    this.centsSlider.value = String(this.settings.cents);
    const centsSign = this.settings.cents > 0 ? "+" : "";
    const centsStr = `${centsSign}${this.settings.cents}${this.t("centsUnit")}`;
    syncSliderCssVars(this.centsSlider, centsStr);
    this.centsReadout.textContent = centsStr;
    this.centsReadout.disabled = pitchDisabled;

    // Speed
    this.speedSlider.disabled = disabled;
    this.speedSlider.value = String(this.settings.speed);
    const speedStr = `${this.settings.speed.toFixed(2)}×`;
    syncSliderCssVars(this.speedSlider, speedStr);
    this.speedReadout.textContent = speedStr;

    for (const btn of this.speedQuickRow.querySelectorAll<HTMLButtonElement>("button[data-speed]")) {
      btn.disabled = disabled;
      btn.setAttribute(
        "aria-pressed",
        String(Math.abs(Number(btn.dataset.speed) - this.settings.speed) < 0.01),
      );
    }

    // Presets
    this.renderPresetsRow();

    // 3-Band EQ & Safety
    const eqDisabled = disabled || dspBlockedByCors;
    const fmtDb = (v: number) => `${v > 0 ? "+" : ""}${v} dB`;
    this.eqBassSlider.disabled = eqDisabled;
    this.eqMidSlider.disabled = eqDisabled;
    this.eqTrebleSlider.disabled = eqDisabled;
    this.eqBassSlider.value = String(this.settings.eq.bass);
    this.eqMidSlider.value = String(this.settings.eq.mid);
    this.eqTrebleSlider.value = String(this.settings.eq.treble);
    syncSliderCssVars(this.eqBassSlider, fmtDb(this.settings.eq.bass));
    syncSliderCssVars(this.eqMidSlider, fmtDb(this.settings.eq.mid));
    syncSliderCssVars(this.eqTrebleSlider, fmtDb(this.settings.eq.treble));
    this.valEqBass.textContent = fmtDb(this.settings.eq.bass);
    this.valEqMid.textContent = fmtDb(this.settings.eq.mid);
    this.valEqTreble.textContent = fmtDb(this.settings.eq.treble);
    this.eqSummaryBadge.textContent = `${this.settings.eq.bass}/${this.settings.eq.mid}/${this.settings.eq.treble}`;

    this.chkMono.disabled = eqDisabled;
    this.chkMono.checked = this.settings.mono;
    this.chkLimiter.disabled = eqDisabled;
    this.chkLimiter.checked = this.settings.limiter;

    // A-B Loop
    this.renderAbLoop();

    // Remember for site
    this.chkRememberSite.disabled = disabled || !this.hostname;
    this.chkRememberSite.checked = this.rememberSite;
    this.siteHostnamePill.textContent = this.hostname ? `· ${this.hostname}` : "";
    this.resetBtn.disabled = disabled;

    this.syncCurrentTabBadgeInAudioTabs();
  }

  private renderAbLoop(): void {
    const ab = this.status.abLoop;
    const isLive = this.status.isLiveStream;
    const hasSeekableMedia =
      this.supported && !this.hostPermissionMissing && this.status.mediaCount > 0 && !isLive;
    const hasBoth = ab.aTime !== null && ab.bTime !== null;

    if (isLive) {
      this.abSummaryBadge.textContent = this.t("abLiveBadge");
      this.abTimeReadout.textContent = this.t("abLiveStream");
      this.abLoopCount.textContent = `${this.t("abLoops")}: 0`;
    } else {
      const aStr = formatTimeSec(ab.aTime);
      const bStr = formatTimeSec(ab.bTime);
      this.abSummaryBadge.textContent =
        ab.aTime !== null && ab.bTime !== null ? `${aStr}→${bStr}` : "--:--";
      this.abTimeReadout.textContent = `A ${aStr} · B ${bStr}`;
      this.abLoopCount.textContent = `${this.t("abLoops")}: ${ab.loopCount}`;
    }

    this.abSetA.disabled = !hasSeekableMedia;
    this.abSetB.disabled = !hasSeekableMedia;
    this.abToggle.disabled = !hasSeekableMedia || !hasBoth;
    this.abToggle.setAttribute("aria-pressed", String(ab.enabled && hasSeekableMedia));
    this.abToggle.textContent = ab.enabled ? this.t("abToggleOn") : this.t("abToggleOff");
    this.abJumpA.disabled = !hasSeekableMedia || ab.aTime === null;
    this.abClear.disabled = !hasSeekableMedia || (ab.aTime === null && ab.bTime === null);

    this.abAMinus.disabled = !hasSeekableMedia || ab.aTime === null;
    this.abAPlus.disabled = !hasSeekableMedia || ab.aTime === null;
    this.abBMinus.disabled = !hasSeekableMedia || ab.bTime === null;
    this.abBPlus.disabled = !hasSeekableMedia || ab.bTime === null;

    const dur = !isLive && this.status.duration > 0 ? this.status.duration : 0;
    if (dur > 0) {
      const playPct = Math.min(100, Math.max(0, (this.status.currentTime / dur) * 100));
      this.abPlayhead.style.left = `${playPct.toFixed(2)}%`;

      if (ab.aTime !== null) {
        const leftPct = Math.min(100, Math.max(0, (ab.aTime / dur) * 100));
        this.abMarkerA.hidden = false;
        this.abMarkerA.style.left = `${leftPct.toFixed(2)}%`;
      } else {
        this.abMarkerA.hidden = true;
      }

      if (ab.bTime !== null) {
        const rightPct = Math.min(100, Math.max(0, (ab.bTime / dur) * 100));
        this.abMarkerB.hidden = false;
        this.abMarkerB.style.left = `${rightPct.toFixed(2)}%`;
      } else {
        this.abMarkerB.hidden = true;
      }

      if (ab.aTime !== null && ab.bTime !== null) {
        const leftPct = Math.min(100, Math.max(0, (ab.aTime / dur) * 100));
        const rightPct = Math.min(100, Math.max(leftPct, (ab.bTime / dur) * 100));
        this.abRangeBar.style.left = `${leftPct.toFixed(2)}%`;
        this.abRangeBar.style.width = `${(rightPct - leftPct).toFixed(2)}%`;
      } else {
        this.abRangeBar.style.width = "0%";
      }
    } else {
      this.abPlayhead.style.left = "0%";
      this.abRangeBar.style.width = "0%";
      this.abMarkerA.hidden = true;
      this.abMarkerB.hidden = true;
    }

    this.syncCurrentTabBadgeInAudioTabs();
  }

  private syncCurrentTabBadgeInAudioTabs(): void {
    if (this.tabId < 0 || this.audioTabs.length === 0) return;
    const target = this.audioTabs.find((t) => t.tabId === this.tabId);
    if (!target) return;
    const nextBadge = formatBadgeState(this.settings, this.status.abLoop).text;
    if (target.badgeText !== nextBadge) {
      target.badgeText = nextBadge;
      target.settings = { ...this.settings, eq: { ...this.settings.eq } };
      this.renderAudioTabs();
    }
  }

  private renderAudioTabs(): void {
    // Auto-collapse entire Active Audio Tabs card when 0 other tabs are audible/controlled
    const otherActiveTabs = this.audioTabs.filter((t) => !t.active);
    if (otherActiveTabs.length === 0) {
      this.audioTabsCard.hidden = true;
      clearChildren(this.audioTabsList);
      return;
    }

    this.audioTabsCard.hidden = false;
    this.audioTabsCount.textContent = String(this.audioTabs.length);
    clearChildren(this.audioTabsList);

    for (const tab of this.audioTabs) {
      const focusBtn = el(
        "button",
        {
          type: "button",
          className: "tab-focus-btn",
          dataset: { active: String(tab.active) },
          title: tab.title,
          on: {
            click: async () => {
              await this.flushPendingSettings();
              await sendRuntimeMessage({ type: "VOLPITCH_BG_FOCUS_TAB", tabId: tab.tabId });
              await this.refreshState(tab.tabId);
            },
          },
        },
        [
          el("span", { className: "tab-title-text", text: tab.title }),
          tab.badgeText ? el("span", { className: "tab-pill", text: tab.badgeText }) : null,
        ],
      );

      const muteTabBtn = el(
        "button",
        {
          type: "button",
          className: "btn icon-btn",
          title: tab.mutedInfo ? this.t("unmute") : this.t("mute"),
          attrs: {
            "aria-label": tab.mutedInfo ? this.t("unmute") : this.t("mute"),
            "aria-pressed": String(tab.mutedInfo),
          },
          on: {
            click: async () => {
              const res = await sendRuntimeMessage<TabAudioSummary[]>({
                type: "VOLPITCH_BG_TOGGLE_TAB_MUTE",
                tabId: tab.tabId,
              });
              if (res.ok && Array.isArray(res.data)) {
                this.audioTabs = res.data;
                this.renderAudioTabs();
              }
            },
          },
        },
        [svgIcon(tab.mutedInfo ? ICONS.volumeMute : ICONS.volumeOn, 13)],
      );

      this.audioTabsList.appendChild(el("li", { className: "tab-row" }, [focusBtn, muteTabBtn]));
    }
  }

  private syncVuCanvasResolution(): {
    width: number;
    height: number;
    ctx: CanvasRenderingContext2D | null;
  } {
    const canvas = this.vuCanvas;
    const dpr = Math.min(2, Math.max(1, window.devicePixelRatio || 1));
    const rect = canvas.getBoundingClientRect();
    const cssW = Math.max(120, Math.round(rect.width || 260));
    const cssH = Math.max(8, Math.round(rect.height || 10));
    const targetW = Math.round(cssW * dpr);
    const targetH = Math.round(cssH * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }
    const ctx = canvas.getContext("2d");
    if (ctx) {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    return { width: cssW, height: cssH, ctx };
  }

  private drawVuMeter(): void {
    const { width: w, height: h, ctx } = this.syncVuCanvasResolution();
    if (!ctx) return;

    ctx.clearRect(0, 0, w, h);

    const meter = this.status.meter;
    const readout = formatVuMeterReadout(this.status, this.prefs.language);
    const level = Math.min(1, Math.max(0, meter.rms * 1.45));

    if (readout.mode === "direct" || readout.mode === "standby") {
      this.peakHold = 0;
      this.peakHoldFrames = 0;
    } else if (meter.peak >= this.peakHold) {
      this.peakHold = meter.peak;
      this.peakHoldFrames = 10;
    } else if (this.peakHoldFrames > 0) {
      this.peakHoldFrames -= 1;
    } else {
      this.peakHold = Math.max(0, this.peakHold - 0.04);
    }

    const segments = 26;
    const gap = 2;
    const segW = (w - gap * (segments + 1)) / segments;
    const barW = Math.max(1, Math.floor(segW * 2) / 2);
    const litCount = Math.round(level * segments);

    for (let i = 0; i < segments; i++) {
      const x = Math.round((gap + i * (segW + gap)) * 2) / 2;
      const frac = i / segments;
      if (readout.mode === "direct") {
        // Subtle calm passthrough bar indicating live untouched playback (DSP engages on adjust)
        ctx.fillStyle = frac < 0.5 ? "rgba(99, 102, 241, 0.30)" : "rgba(56, 189, 248, 0.30)";
      } else if (readout.mode === "standby") {
        ctx.fillStyle = "rgba(245, 158, 11, 0.28)";
      } else if (i < litCount) {
        if (frac > 0.86) ctx.fillStyle = "#F43F5E";
        else if (frac > 0.68) ctx.fillStyle = "#F59E0B";
        else if (frac > 0.4) ctx.fillStyle = "#38BDF8";
        else ctx.fillStyle = "#6366F1";
      } else {
        ctx.fillStyle = "rgba(148, 163, 184, 0.24)";
      }
      ctx.fillRect(x, 1, barW, Math.max(2, h - 2));
    }

    if (this.peakHold > 0.02) {
      const px = Math.min(w - 3, Math.max(2, Math.round(this.peakHold * (w - 4))));
      const peakNeutral =
        getComputedStyle(document.documentElement).getPropertyValue("--text-primary").trim() ||
        "#F8FAFC";
      ctx.fillStyle = meter.clipping ? "#F43F5E" : peakNeutral;
      ctx.fillRect(px, 0, 2, h);
    }

    this.meterDb.textContent = readout.text;
    this.meterDb.dataset.clip = String(readout.clip);
    this.meterDb.dataset.mode = readout.mode;
  }

  private async flushPendingSettings(): Promise<void> {
    if (this.pushDebounceTimer !== null) {
      window.clearTimeout(this.pushDebounceTimer);
      this.pushDebounceTimer = null;
      await this.pushSettingsNow();
    }
  }

  private updateSettings(patch: Partial<AudioSettings>, immediate: boolean): void {
    this.settingsSeq += 1;
    this.settings = {
      ...this.settings,
      ...patch,
      eq: patch.eq ? { ...patch.eq } : { ...this.settings.eq },
    };
    this.renderControls();

    if (immediate) {
      if (this.pushDebounceTimer !== null) {
        window.clearTimeout(this.pushDebounceTimer);
        this.pushDebounceTimer = null;
      }
      void this.pushSettingsNow();
    } else {
      if (this.pushDebounceTimer !== null) {
        window.clearTimeout(this.pushDebounceTimer);
      }
      this.pushDebounceTimer = window.setTimeout(() => {
        this.pushDebounceTimer = null;
        void this.pushSettingsNow();
      }, 28);
    }
  }

  private async pushSettingsNow(): Promise<void> {
    if (!this.supported || this.hostPermissionMissing || this.tabId < 0) return;
    const targetTabId = this.tabId;
    const seq = this.settingsSeq;
    const payloadSettings: AudioSettings = {
      ...this.settings,
      eq: { ...this.settings.eq },
    };
    const res = await sendRuntimeMessage<{
      settings: AudioSettings;
      status: MediaStatusSnapshot;
    }>({
      type: "VOLPITCH_BG_UPDATE_SETTINGS",
      tabId: targetTabId,
      settings: payloadSettings,
    });
    if (res.ok && res.data && this.tabId === targetTabId && seq === this.settingsSeq) {
      const statusFlagsChanged =
        res.data.status.mediaCount !== this.status.mediaCount ||
        res.data.status.corsDegraded !== this.status.corsDegraded ||
        res.data.status.isLiveStream !== this.status.isLiveStream;
      this.status = res.data.status;
      if (statusFlagsChanged) {
        this.renderControls();
      } else {
        this.renderAbLoop();
      }
      this.drawVuMeter();
    } else if (!res.ok && this.tabId === targetTabId && seq === this.settingsSeq && document.visibilityState !== "hidden") {
      await this.refreshState(targetTabId);
    }
  }

  private async dispatchAbAction(action: AbLoopAction): Promise<void> {
    if (!this.supported || this.hostPermissionMissing || this.tabId < 0) return;
    const targetTabId = this.tabId;
    const res = await sendRuntimeMessage<MediaStatusSnapshot>({
      type: "VOLPITCH_BG_AB_ACTION",
      tabId: targetTabId,
      action,
    });
    if (res.ok && res.data && this.tabId === targetTabId) {
      this.status = res.data;
      this.renderAbLoop();
    } else if (!res.ok && this.tabId === targetTabId && document.visibilityState !== "hidden") {
      await this.refreshState(targetTabId);
    }
  }

  private async handleResetAll(): Promise<void> {
    if (!this.supported || this.hostPermissionMissing || this.tabId < 0) return;
    if (this.pushDebounceTimer !== null) {
      window.clearTimeout(this.pushDebounceTimer);
      this.pushDebounceTimer = null;
    }
    const targetTabId = this.tabId;
    const seq = ++this.settingsSeq;
    const res = await sendRuntimeMessage<{
      settings: AudioSettings;
      status: MediaStatusSnapshot;
    }>({
      type: "VOLPITCH_BG_RESET_TAB",
      tabId: targetTabId,
    });
    if (this.tabId !== targetTabId || seq !== this.settingsSeq) return;
    this.settings = res.ok && res.data ? res.data.settings : cloneDefaultSettings();
    if (res.ok && res.data) {
      this.status = res.data.status;
    }
    this.renderControls();
    this.drawVuMeter();
    this.setLiveStatus(this.t("statusResetDone"));
  }

  private async refreshState(overrideTabId?: number): Promise<void> {
    if (this.pushDebounceTimer !== null) {
      window.clearTimeout(this.pushDebounceTimer);
      this.pushDebounceTimer = null;
    }
    const reqSeq = ++this.refreshSeq;
    if (overrideTabId !== undefined && overrideTabId !== this.tabId) {
      this.settingsSeq += 1;
    }
    const settingsSeqBefore = this.settingsSeq;
    const res = await sendRuntimeMessage<TabFullStatePayload>({
      type: "VOLPITCH_BG_GET_TAB_STATE",
      tabId: overrideTabId,
    });
    if (reqSeq !== this.refreshSeq) return;
    if (res.ok && res.data) {
      const sameTabMutatedInFlight =
        res.data.tabId === this.tabId && this.settingsSeq !== settingsSeqBefore;
      this.tabId = res.data.tabId;
      this.hostname = res.data.hostname;
      this.supported = res.data.supported;
      this.hostPermissionMissing = Boolean(res.data.hostPermissionMissing);
      this.rememberSite = res.data.rememberSite;
      if (!sameTabMutatedInFlight) {
        this.settings = res.data.settings;
        this.status = res.data.status;
      }
      this.audioTabs = res.data.audioTabs;
    }
    this.renderControls();
    this.renderAudioTabs();
    this.drawVuMeter();
  }

  private stopPolling(): void {
    if (this.pollTimer !== null) {
      window.clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }

  private cleanupTimers(flushPendingSettings = false): void {
    this.stopPolling();
    if (this.pushDebounceTimer !== null) {
      window.clearTimeout(this.pushDebounceTimer);
      this.pushDebounceTimer = null;
      if (flushPendingSettings) {
        void this.pushSettingsNow();
      }
    }
    if (this.statusClearTimer !== null) {
      window.clearTimeout(this.statusClearTimer);
      this.statusClearTimer = null;
    }
  }

  private startPolling(): void {
    if (this.pollTimer !== null || document.visibilityState === "hidden") return;
    this.pollTimer = window.setInterval(async () => {
      if (
        this.pollInFlight ||
        document.visibilityState === "hidden" ||
        !this.supported ||
        this.hostPermissionMissing ||
        this.tabId < 0
      ) {
        return;
      }
      const targetTabId = this.tabId;
      this.pollInFlight = true;
      try {
        const res = await sendRuntimeMessage<MediaStatusSnapshot>({
          type: "VOLPITCH_BG_POLL_STATUS",
          tabId: targetTabId,
        });
        if (res.ok && res.data && this.tabId === targetTabId) {
          const mediaChanged =
            res.data.mediaCount !== this.status.mediaCount ||
            res.data.corsDegraded !== this.status.corsDegraded ||
            res.data.isLiveStream !== this.status.isLiveStream;
          this.status = res.data;
          if (mediaChanged) {
            this.renderControls();
          } else {
            this.renderAbLoop();
          }
          this.drawVuMeter();
        }
      } finally {
        this.pollInFlight = false;
      }
    }, 120);
  }
}

const app = new VolPitchPopupApp();
void app.init();

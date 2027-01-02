<p align="center"><img src="extension/icons/icon-128.png" width="96" alt="VolPitch"></p>

<h1 align="center">VolPitch (音扬)</h1>

<p align="center"><b><a href="README.md">English</a></b> · <a href="README.zh-CN.md">简体中文</a> · <a href="README.ja.md">日本語</a> · <a href="README.ko.md">한국어</a> · <a href="README.de.md">Deutsch</a> · <a href="README.fr.md">Français</a> · <a href="README.es.md">Español</a></p>

> **Video too quiet? Want to change a song's key or loop a fast solo at 0.75× speed? Boost volume up to 600%, shift pitch cleanly, adjust speed, tune 3-band EQ & loop A–B — 100% free and local.**

**VolPitch (音扬)** puts a **600% volume booster** (with anti-clip protection), **real-time pitch shifter (±12 semitones & ±50 cents)**, **natural-voice speed control (0.25×–4×)**, **3-band EQ**, and **A–B practice loop** into one fast, clean popup — zero ads, zero accounts, zero tracking, working on **Firefox 140+** (Desktop & Android 142+) and **Chrome / Edge 120+**.

<p align="center"><b><a href="https://microsoftedge.microsoft.com/addons/detail/jollfkijokhhnfajphpcgcllkpcbjnnd">Install on Microsoft Edge</a></b> · <a href="https://isot.si/volpitch/">Product Page</a> · <a href="https://isot.si/volpitch/privacy/">Privacy Policy</a> · <a href="BUILD.md">AMO Build Guide</a> · <a href="CHROMEWEBSTORE.md">Chrome Web Store Spec</a> · <a href="LICENSE">MIT License</a></p>

---

## Screenshots

<p align="center">
  <img src="assets/store-screenshots/01-600-volume-booster-and-pitch-shifter.png" alt="VolPitch 600% volume booster, live VU meter and pitch shifter" width="880" />
</p>

| 3-Band EQ & A–B Practice Loop | Active Audio Tabs & Site Memory |
| :---: | :---: |
| <img src="assets/store-screenshots/02-3band-eq-and-ab-practice-loop.png" alt="3-band EQ and A-B practice loop" width="430" /> | <img src="assets/store-screenshots/03-multitab-audio-switcher-and-site-memory.png" alt="Multi-tab audio switcher and per-site memory" width="430" /> |

---

## 3-Step Quick Start

1. **Play**: Start any video, song, podcast, or online course in your browser.
2. **Tune**: Click **VolPitch** (or press `Alt+Shift+A`) to boost volume up to 600%, shift pitch in semitones or cents, slow down/speed up naturally, pick a preset, or mark an A–B practice loop.
3. **Reset or Remember**: Press `R` (or `Alt+Shift+0`) anytime to snap back to normal, or check **Remember settings for this site** so quiet platforms automatically sound loud next time.

---

## What It Solves

| Everyday Problem | How VolPitch Helps |
|---|---|
| **Lectures or movies are too quiet on laptop speakers** | Boost volume up to 600% with automatic anti-clip protection and a live level meter — plus a 1-click Voice preset |
| **Song is too high/low to sing or play along** | Transpose up or down a full octave (±12 semitones) plus ±50 cents fine tuning; snaps back to 0 ms passthrough at 0 |
| **Need to practice a tricky guitar riff or foreign audio** | Slow down to 0.25×–0.75× without chipmunk voices, set A–B loop boundaries with ±0.5s nudging, and repeat automatically |
| **Noisy tab playing somewhere in 30 open tabs** | See every audible tab in one list to jump to it or mute it in one click |
| **Worried about audio plugins spying or breaking sites** | 100% local in-memory processing (never records audio), zero idle background scripts, and built-in safety against silent muting on restricted streams |

---

## Keyboard Shortcuts

| Action | Default Shortcut |
|---|---|
| Open VolPitch popup | `Alt+Shift+A` |
| Raise / lower volume (`±25%`) | `Alt+Shift+Up` / `Alt+Shift+Down` |
| Reset active tab audio | `Alt+Shift+0` (or `R` inside popup) |

---

## Build & Load Locally

Requires **Node.js >= 22.0.0** (zero runtime npm dependencies):

```bash
npm install
npm run check
```

- **Firefox 140+**: `about:debugging#/runtime/this-firefox` → **Load Temporary Add-on…** → `dist-firefox/manifest.json`
- **Microsoft Edge (1-Click Store Install)**: [Install from Microsoft Edge Add-ons](https://microsoftedge.microsoft.com/addons/detail/jollfkijokhhnfajphpcgcllkpcbjnnd)
- **Chrome / Edge 120+ (Load Unpacked)**: `chrome://extensions` → **Developer mode** → **Load unpacked** → `dist-chromium/`

<details>
<summary><b>Technical Architecture, DSP & AMO Compliance (for Developers & Reviewers)</b></summary>

- **CSP-Proof Pitch Shifter**: Native Web Audio 4-phase Hann delay-line architecture (zero `AudioWorklet` / `blob:` worker CSP breakage, unity-gain Hann sum verified across 8 kHz–192 kHz, automatic `0 ms` dry bypass at `0 st / 0¢`).
- **CORS Safety Guard**: `classifyMediaCorsSafety()` prevents silent muting on cross-origin media lacking CORS headers while keeping native volume, speed, and A–B loop working.
- **Minimal Permissions & Air-Gapped CSP**: Uses only `storage`, `tabs`, `activeTab`, on-demand `scripting`, and `http(s)://*/*` (no `downloads`, `cookies`, `history`, or `tabCapture`); offline CSP (`connect-src 'self' data: blob:`) + Firefox `data_collection_permissions: { required: ["none"] }`.
- **Verified Suite**: `52/52` automated tests PASS (including 1,200-step DSP fuzz & live Chromium WAV CDP E2E) and `web-ext lint --warnings-as-errors` (`0/0/0`).

</details>

---

## Homepage & License

- **Homepage**: [https://isot.si/volpitch/](https://isot.si/volpitch/) · **Privacy Policy**: [https://isot.si/volpitch/privacy/](https://isot.si/volpitch/privacy/)
- **License**: [MIT License](LICENSE) © 2026 [showhoo](https://github.com/showhoo)

## Maintainer

<p>
  <a href="https://isot.si/">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://isot.si/assets/brand/badge-maintained-dark.svg">
      <source media="(prefers-color-scheme: light)" srcset="https://isot.si/assets/brand/badge-maintained-light.svg">
      <img alt="Powered by isot.si" src="https://isot.si/assets/brand/badge-maintained-dark.svg" height="28">
    </picture>
  </a>
</p>

<p align="center"><img src="extension/icons/icon-128.png" width="96" alt="VolPitch"></p>

<h1 align="center">VolPitch (音扬)</h1>

<p align="center"><b><a href="README.md">English</a></b> · <a href="README.zh-CN.md">简体中文</a> · <a href="README.ja.md">日本語</a> · <a href="README.ko.md">한국어</a> · <a href="README.de.md">Deutsch</a> · <a href="README.fr.md">Français</a> · <a href="README.es.md">Español</a></p>

> **Video too quiet? Practicing a song in a different key? Boost up to 600%, shift pitch cleanly, control speed, shape 3-band EQ & loop A–B — 100% local, zero telemetry.**

**VolPitch (音扬)** (`volpitch@isot.si`) is a 100% local, zero-telemetry Manifest V3 browser extension for **Firefox 140.0+** (Desktop & Android `142.0+`) and **Chrome / Edge 120+**. It combines the everyday usefulness of a **600% volume booster** with a **musician-grade real-time pitch shifter, tempo controller, 3-band equalizer, and A–B loop practice studio** — engineered with a CSP-proof native Web Audio engine and zero idle background overhead.

<p align="center"><a href="https://isot.si/volpitch/">Homepage</a> · <a href="BUILD.md">AMO Build Guide</a> · <a href="CHROMEWEBSTORE.md">Chrome Web Store Spec</a> · <a href="LICENSE">License</a></p>

---

## 3-Step Quick Start

1. Play any video, song, podcast, or online course in your browser.
2. Click the **VolPitch** toolbar icon (or press `Alt+Shift+A`) to boost volume, shift semitones/cents, adjust speed, pick a preset, or mark an A–B practice loop.
3. Press `R` (or `Alt+Shift+0`) anytime to reset back to flat audio, or check **Remember settings for this site** to restore your setup automatically on future visits.

---

## Core Capabilities

| Capability | Everyday Benefit & Technical Architecture |
|---|---|
| **0%–600% Volume Booster + Soft Limiter** | Amplify quiet lectures, podcasts, and movies up to `6.0×` gain with a toggleable `DynamicsCompressorNode` Soft Limiter (`-1 dB` threshold, `12:1` ratio) and a live segmented Canvas VU meter (RMS + peak hold + clip indicator) |
| **CSP-Proof 4-Phase Hann Pitch Shifter** | Transpose `-12` to `+12` semitones (`±1` octave) and fine-tune `-50` to `+50` cents (ideal for `432 Hz` or slightly detuned vintage tracks). Built purely with native Web Audio nodes (single 8-channel phase-locked `AudioBufferSourceNode` + `ChannelSplitterNode(8)` + 4× `DelayNode` + 4× normalized `0.5·sin²(πφ)` Hann windows summing to exact `1.000` unity gain) — zero `AudioWorklet` CSP failures on YouTube, Spotify, or Bilibili, and automatic `0 ms` bit-transparent bypass at `0 st / 0¢` |
| **Pitch-Preserving Tempo (`0.25×–4.00×`)** | Smooth slider (`0.05×` step) plus quick `0.5×`, `0.75×`, `1×`, `1.25×`, `1.5×`, `2×` chips with `preservesPitch = true` and automatic protection against player speed resets |
| **A–B Loop Practice Studio** | 1-click **Set A**, **Set B**, **Loop On/Off**, **Jump A**, **Clear**, `±0.5 s` fine nudge controls, visual range playhead, and live loop counter for guitar/piano/vocal practice & language shadowing |
| **3-Band EQ, Mono Mix & 5 Presets** | LowShelf `120 Hz` Bass, Peaking `1 kHz` Mid, HighShelf `6 kHz` Treble (`-12 dB` to `+12 dB`), click-free `0.5·(L+R)` Mono Downmix toggle, and 5 instant presets (`Flat`, `Voice`, `Bass`, `Night`, `Practice 0.75×`) |
| **Multi-Tab Audio Switcher & Site Memory** | View every audible or VolPitch-controlled tab in one list, jump focus or mute in one click, see live state on the dynamic toolbar badge (`250%`, `+2st`, `1.5x`, `AB`), and optionally persist per-hostname settings in `storage.local` |
| **CORS Safety Guard & Zero Idle Overhead** | Dynamically injected strictly on demand via `scripting.executeScript` (0-byte idle overhead on normal tabs). Detects unverified cross-origin direct media URLs before attaching Web Audio so user audio is **never** silently muted — degrading cleanly to native volume/speed + A–B loop with a transparent notice |

---

## Keyboard Shortcuts

| Action | Default Shortcut |
|---|---|
| Open VolPitch Audio Workbench | `Alt+Shift+A` |
| Boost Active Tab Volume (`+25%`) | `Alt+Shift+Up` |
| Lower Active Tab Volume (`-25%`) | `Alt+Shift+Down` |
| Reset Active Tab Audio (Flat Default) | `Alt+Shift+0` (or `R` inside popup) |

---

## Build, Test & Package From Source

Requires **Node.js >= 22.0.0** (zero native binaries, zero Python, zero runtime npm dependencies):

```bash
npm install
npm run check
```

Runs strict TypeScript checking, unminified `esbuild` bundling (`minify: false`, `keepNames: true`), pure-Node DSP / AMO compliance tests, live headless Chromium CDP E2E tests against a real generated WAV `<audio>` fixture, and deterministic PKZIP packaging into `dist-extension/`:

- `dist-extension/volpitch-firefox-0.1.0.xpi` — Mozilla Firefox `140.0+` (Desktop & Android `142.0+`) MV3 package
- `dist-extension/volpitch-firefox-0.1.0-source.zip` — Self-contained AMO reviewer source bundle
- `dist-extension/volpitch-chromium-0.1.0.zip` — Chrome / Edge `120+` MV3 package

---

## Load Unpacked in Browsers

- **Firefox 140+**: Open `about:debugging#/runtime/this-firefox` → **Load Temporary Add-on…** → select `dist-firefox/manifest.json`.
- **Chrome / Edge 120+**: Open `chrome://extensions` → enable **Developer mode** → **Load unpacked** → select `dist-chromium/`.

---

## Privacy, Security & AMO Compliance

- **Air-Gapped Offline CSP**: `"extension_pages": "script-src 'self'; object-src 'self'; connect-src 'self' data: blob:"` blocks outbound network requests from extension pages.
- **Explicit Zero-Data Declaration**: Firefox manifest declares `data_collection_permissions: { required: ["none"] }` with zero analytics, zero telemetry, zero accounts, and zero cloud servers.
- **Minimal Permissions**: Only `storage`, `tabs`, `activeTab`, `scripting`, and `http(s)://*/*` — zero `downloads`, `cookies`, `history`, or `tabCapture`.
- **Clean Auditable Code**: Zero `eval()`, zero `new Function()`, zero `.innerHTML`, zero inline scripts/event handlers, and zero external CDN URLs.

---

## Homepage & License

- **Homepage**: [https://isot.si/volpitch/](https://isot.si/volpitch/)
- **AMO Build Guide**: [BUILD.md](BUILD.md)
- **Chrome Web Store Spec**: [CHROMEWEBSTORE.md](CHROMEWEBSTORE.md)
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

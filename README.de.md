<p align="center"><img src="extension/icons/icon-128.png" width="96" alt="VolPitch"></p>

<h1 align="center">VolPitch (音扬)</h1>

<p align="center"><a href="README.md">English</a> · <a href="README.zh-CN.md">简体中文</a> · <a href="README.ja.md">日本語</a> · <a href="README.ko.md">한국어</a> · <b><a href="README.de.md">Deutsch</a></b> · <a href="README.fr.md">Français</a> · <a href="README.es.md">Español</a></p>

> **Video zu leise? Einen Song in einer anderen Tonart üben? Bis zu 600 % Lautstärke-Boost, sauberer Pitch-Shifter, Tempo, 3-Band-EQ & A–B-Loop — 100 % lokal, ohne Telemetrie.**

**VolPitch (音扬)** (`volpitch@isot.si`) ist eine 100 % lokale Manifest-V3-Audio-Workbench für **Firefox 140.0+** (Desktop & Android `142.0+`) sowie **Chrome / Edge 120+** — komplett offline, ohne Konto und ohne Hintergrund-Overhead auf inaktiven Tabs.

<p align="center"><b><a href="https://microsoftedge.microsoft.com/addons/detail/jollfkijokhhnfajphpcgcllkpcbjnnd">Für Microsoft Edge installieren</a></b> · <a href="https://isot.si/volpitch/">Startseite</a> · <a href="BUILD.md">AMO-Build-Anleitung</a> · <a href="CHROMEWEBSTORE.md">Chrome-Web-Store-Spezifikation</a> · <a href="LICENSE">Lizenz</a></p>

---

## Schnellstart in 3 Schritten

1. Spielen Sie ein beliebiges Video, Lied, einen Podcast oder Kurs im Browser ab.
2. Klicken Sie auf das **VolPitch**-Symbol (oder drücken Sie `Alt+Shift+A`), um Lautstärke, Tonhöhe, Geschwindigkeit, Presets oder eine A–B-Schleife einzustellen.
3. Drücken Sie jederzeit `R` (oder `Alt+Shift+0`) zum Zurücksetzen oder aktivieren Sie **Einstellungen für diese Website merken**.

---

## Hauptfunktionen

- **0 %–600 % Volume Booster + Soft Limiter**: Verstärkung bis `6,0×` mit zuschaltbarem Soft-Limiter (`-1 dB`, `12:1`) gegen Übersteuern und Live-Canvas-VU-Meter.
- **CSP-fester 4-Phasen-Hann-Pitch-Shifter**: `±12` Halbtöne und `±50` Cent Feinstimmung (z. B. `432 Hz`). Reines natives Web Audio ohne `AudioWorklet`-CSP-Blockaden auf YouTube/Spotify; automatischer `0 ms`-Bypass bei `0 st / 0¢`.
- **Tempo mit Tonhöhenerhalt (`0,25×–4,00×`)**: `preservesPitch = true` und Schutz vor Player-Resets.
- **A–B-Loop-Übungsstudio**: A/B setzen, `±0,5 s` Feinanpassung, Sprung zu A und Schleifenzähler.
- **3-Band-EQ, Mono-Mix & 5 Presets**: `120 Hz` / `1 kHz` / `6 kHz` (`±12 dB`), Mono-Downmix und `Flat`, `Voice`, `Bass`, `Night`, `Practice 0.75×`.
- **Multi-Tab-Audiowechsler & CORS-Schutz**: Alle aktiven Audio-Tabs auf einen Blick fokussieren oder stummschalten; geschützte Cross-Origin-Dateien werden niemals stummgeschaltet.

## Tastenkürzel

- `Alt+Shift+A` — VolPitch öffnen
- `Alt+Shift+Up` / `Alt+Shift+Down` — Lautstärke `+25 %` / `-25 %`
- `Alt+Shift+0` (oder `R` im Popup) — Alles zurücksetzen

## Aus dem Quellcode bauen & testen

**Node.js >= 22.0.0** (null Laufzeitabhängigkeiten):

```bash
npm install
npm run check
```

- [https://isot.si/volpitch/](https://isot.si/volpitch/) · [MIT License](LICENSE) © 2026 [showhoo](https://github.com/showhoo)

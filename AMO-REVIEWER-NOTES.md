# Mozilla AMO Reviewer Notes — VolPitch v0.1.0 (`volpitch@isot.si`)

Thank you for reviewing **VolPitch — Volume Booster, Pitch & Speed**! This guide covers unminified build reproduction, 30-second functional testing, our CSP-proof Web Audio DSP architecture, zero-telemetry guarantees, and minimal permissions.

---

## 1. Reproducible Unminified Build From Source

All extension scripts inside `dist-firefox/` (`background.js`, `popup.js`, `audio-controller.js`) are bundled by `esbuild` with **`minify: false`** and **`keepNames: true`** so every emitted file is 100% human-readable and maps cleanly back to `src/`.

### Environment Requirements
- **Operating System**: Linux, macOS, or Windows (x64 / arm64)
- **Node.js**: `>= 22.0.0` (LTS) and **npm `>= 10.0.0`**
- **Zero Native / Python / CLI Binaries**: Pure JavaScript icon generation (`scripts/generate-icons.mjs`) and deterministic PKZIP/XPI packaging (`scripts/build-extension.mjs`) using Node's built-in `node:zlib`. Zero runtime `dependencies`.

### Exact Reproduction Commands
Unpack `volpitch-firefox-0.1.0-source.zip` into an empty directory and run:

```bash
npm ci
npm run build
```

Or execute the full verification pipeline (strict TypeScript check, build, unit + AMO compliance + live headless CDP E2E tests, and deterministic XPI packaging):

```bash
npm ci
npm run check
```

Generated artifacts in `dist-extension/`:
- `dist-extension/volpitch-firefox-0.1.0.xpi` (exact contents of `dist-firefox/`)
- `dist-extension/volpitch-firefox-0.1.0-source.zip` (clean source tree)

See `BUILD.md` for the complete entrypoint-to-output mapping table.

---

## 2. 30-Second Functional Testing Steps for Reviewers

1. Install `volpitch-firefox-0.1.0.xpi` in Firefox 140+ (or Firefox for Android 142+).
2. Open any webpage with a `<video>` or `<audio>` player (e.g. YouTube, Vimeo, SoundCloud, Bilibili, or a local HTML audio test page) and press Play.
3. Click the **VolPitch** toolbar icon (or press `Alt+Shift+A`). Observe the live Canvas VU meter reacting to audio in real time.
4. Drag the **Volume Boost** slider up to `300%` (note the toolbar badge updates to `300%` in amber, and the Soft Limiter protects against speaker clipping).
5. Tap `+1` / `-1` semitones or slide **Fine Tune (cents)** — the 4-phase Hann pitch shifter shifts key smoothly without using `AudioWorklet` (so strict site CSPs never break it); click the center semitone readout to return to `0 st` (`Bypass (0 ms)`).
6. Adjust **Playback Speed** (`0.5×` – `2×`), expand **3-Band EQ & Safety** (Bass/Mid/Treble, Mono Mix, Soft Limiter), and expand **A–B Practice Loop** (`Set A` → `Set B` → watch automatic wrap-around and loop counter).
7. Click **Reset** (or press `R` / `Alt+Shift+0`) to restore flat passthrough immediately.

---

## 3. Privacy, Security & CSP-Proof DSP Architecture

- **Kernel-Enforced Offline CSP**: `"extension_pages": "script-src 'self'; object-src 'self'; connect-src 'self' data: blob:"` prevents extension pages from making outbound network calls.
- **Explicit Zero Data Collection**: Declares `data_collection_permissions: { required: ["none"] }` with zero analytics, zero telemetry, zero accounts, and zero remote servers.
- **Zero Dynamic Code or Unsafe DOM Sinks**: Zero `eval()`, zero `new Function()`, zero `.innerHTML` / `.outerHTML` / `insertAdjacentHTML` / `document.write`, zero inline scripts/event handlers, zero `AudioWorklet` / `blob:` worker loading, and zero external CDN links.
- **CORS Safety Guard**: Before attaching `createMediaElementSource()`, `classifyMediaCorsSafety()` checks whether the media source is `srcObject`, `blob:`, `data:`, same-origin, or explicitly CORS-enabled. Direct cross-origin media lacking CORS headers is never silently muted — VolPitch degrades cleanly to native volume/speed + A–B loop and displays a clear notice in the popup.

---

## 4. Permission Justifications

- `storage`: Stores user UI preferences (language, theme, drawer state), active per-tab session adjustments in `storage.session`, and optional per-hostname audio settings in `storage.local` when the user enables "Remember settings for this site".
- `tabs`: Lists tabs currently playing audio (`tab.audible`) in the Multi-Tab Audio Switcher, jumps focus or toggles mute on user click, and checks URLs to restore user-remembered site profiles.
- `activeTab`: Grants immediate access to the active tab when invoked via toolbar popup click or keyboard shortcuts (`Alt+Shift+A`, `Alt+Shift+Up`, `Alt+Shift+Down`, `Alt+Shift+0`).
- `scripting`: Injects `audio-controller.js` strictly **on demand** when the user opens VolPitch, invokes a shortcut, or visits a site they explicitly chose to remember — leaving zero idle scripts on normal browsing tabs.
- `host_permissions` (`http://*/*`, `https://*/*`): Required so users can boost volume, shift pitch, change speed, or practice A–B loops on any video, music, podcast, or course website they visit, and auto-restore saved settings on sites they explicitly opt into remembering.
- **Not Requested**: Intentionally avoids `downloads`, `cookies`, `history`, and `tabCapture` so Firefox Desktop, Firefox Android 142+, Chrome, and Edge share one lightweight, zero-bloat engine.

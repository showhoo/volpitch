# Building VolPitch From Source (Mozilla AMO Reviewer Guide)

This document provides exact, deterministic commands to reproduce the Firefox (`dist-firefox/` and `volpitch-firefox-0.1.0.xpi`) and Chromium (`dist-chromium/` and `volpitch-chromium-0.1.0.zip`) Manifest V3 packages from `volpitch-firefox-0.1.0-source.zip`.

## 1. Environment Requirements

- **Operating System**: Linux, macOS, or Windows (x64 / arm64)
- **Node.js**: `>= 22.0.0` (verified with Node `v22.x` LTS)
- **npm**: `>= 10.0.0` (bundled with Node.js 22)
- **Native / System Binaries**: **None required.** PNG icon generation (`scripts/generate-icons.mjs`) and `.xpi` / `.zip` archive creation (`scripts/build-extension.mjs`) use Node's built-in `node:zlib` with zero native C++ image add-ons and zero external CLI dependencies (`zip` or `python` are not required).
- **Runtime npm Dependencies**: **Zero** (`dependencies` is omitted; only `typescript`, `esbuild`, and `@types/node` are used at build/test time).

## 2. Step-by-Step Build Reproduction

Unpack `volpitch-firefox-0.1.0-source.zip` into a clean directory and run:

```bash
# 1. Install build-only devDependencies (TypeScript + esbuild)
npm install

# 2. (Optional) Regenerate 16/32/48/128 PNG icons from pure-Node SDF renderer
npm run icons:gen

# 3. Build unminified extension bundles, run AMO 2026 static gate, and package .xpi/.zip
npm run build

# 4. Run full typecheck + unit/security/AMO/CDP E2E test suite (node --test)
npm test
```

Or execute the complete verification pipeline in a single command:

```bash
npm run check
```

## 3. Build Architecture & Output Mapping

`scripts/build-extension.mjs` bundles TypeScript sources with **`minify: false`** and **`keepNames: true`** so every emitted JavaScript file in `dist-firefox/` is 100% human-readable and maps directly to `src/`:

| Source Entrypoint | Emitted File in `dist-firefox/` | Format | Purpose |
|---|---|---|---|
| `extension/manifest.base.json` | `manifest.json` | JSON | Injects `gecko` (`volpitch@isot.si`, `strict_min_version: "140.0"`, `data_collection_permissions: { required: ["none"] }`), `gecko_android` (`strict_min_version: "142.0"`), and `background.scripts` |
| `src/background/background.ts` | `background.js` | ESM (`minify: false`) | MV3 Event Page coordinator, on-demand script injection, remembered-site auto-restore, tab audio switcher, dynamic badge, and shortcuts |
| `src/content/audio-controller.ts` | `audio-controller.js` | IIFE (`minify: false`) | On-demand Web Audio DSP chain (4-phase Hann pitch shifter, 3-band EQ, mono mix, 0–600% volume boost, soft limiter, CORS guard, speed, A–B loop) |
| `src/ui/popup.ts` | `popup.js` | ESM (`minify: false`) | Tactile popup workbench UI with live Canvas VU meter, presets, EQ/A–B drawers, theme & EN/zh-CN switch |

Generated packages are written to `dist-extension/`:

- `dist-extension/volpitch-firefox-0.1.0.xpi` — Exact contents of `dist-firefox/`
- `dist-extension/volpitch-firefox-0.1.0-source.zip` — Clean source tree for AMO review
- `dist-extension/volpitch-chromium-0.1.0.zip` — Exact contents of `dist-chromium/`

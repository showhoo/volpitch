# Chrome Web Store Listing — VolPitch — Volume Booster, Pitch & Speed

> Last Updated: 2027-01-02

## Store Listing

**Extension Name** [REQUIRED]
VolPitch — Volume Booster, Pitch & Speed

**Short Description** [REQUIRED]
Boost quiet videos up to 600%, shift song pitch in semitones or cents, adjust speed, EQ & A-B loop — 100% local, zero telemetry.

**Detailed Description** [REQUIRED]
Video too quiet on your laptop speakers? Practicing a song in a different key or slowing down a fast guitar solo? VolPitch combines a 600% volume booster, real-time pitch shifter, tempo controller, 3-band EQ, and A-B practice loop into one fast, 100% local audio workbench — with zero accounts, zero paywalls, and zero tracking.

WHY LISTENERS & MUSICIANS CHOOSE VOLPITCH
• Boost Quiet Audio Up to 600% — Raise volume smoothly on lectures, podcasts, movies, and calls, with a built-in Soft Limiter that prevents harsh speaker clipping and distortion.
• Shift Song Key & Fine-Tune Cents — Transpose any playing video or audio up or down a full octave (-12 to +12 semitones) and fine-tune ±50 cents for 432Hz tuning or slightly detuned vintage recordings. Automatically switches to zero-latency passthrough when set to 0.
• Adjust Speed Without Chipmunk Voices — Control playback tempo from 0.25x to 4.00x (with quick 0.5x, 0.75x, 1x, 1.25x, 1.5x, and 2x buttons) while keeping original pitch intact.
• A-B Loop Practice Studio — Mark point A and point B in one click, fine-nudge markers by ±0.5 seconds, track your loop count, and repeat tough musical phrases or language-shadowing clips effortlessly.
• 3-Band EQ, Mono Mix & 5 Instant Presets — Shape Bass (120Hz), Mid (1kHz), and Treble (6kHz), downmix uneven left/right audio to Mono, or switch between Flat, Voice/Lecture, Bass Boost, Night Mode, and Practice 0.75x presets in one tap.
• Multi-Tab Audio Switcher & Site Memory — See every audible tab at a glance, jump to it or mute it in one click, and optionally remember your preferred settings per website.
• 100% Local & Private — Runs entirely inside your browser with zero external network requests, zero analytics, and zero background overhead on tabs you haven't boosted.

3-STEP GUIDE
1. Start playing any video, song, podcast, or online course.
2. Click the VolPitch toolbar icon (or press Alt+Shift+A) to boost volume, shift pitch, adjust speed, or mark an A-B loop.
3. Press R (or Alt+Shift+0) anytime to reset everything back to normal, or check "Remember site" to save your setup automatically.

KEYBOARD SHORTCUTS
• Alt+Shift+A — Open VolPitch audio workbench
• Alt+Shift+Up / Alt+Shift+Down — Raise or lower active tab volume (±25%)
• Alt+Shift+0 — Reset active tab volume, pitch, speed, EQ & A-B loop

SUPPORT & LINKS
Homepage: https://isot.si/volpitch/
Privacy Policy: https://isot.si/volpitch/privacy/
Contact: hello@isot.si

**Category** [REQUIRED]
Tools

**Single Purpose** [REQUIRED]
Adjusts local audio playback on web pages — volume boost, pitch shifting, playback speed, 3-band EQ, mono downmix, and A-B looping — entirely inside the user's browser.

**Primary Language** [REQUIRED]
English (with built-in Simplified Chinese `zh_CN` localization)

---

## Graphics & Assets

| Asset | Dimensions | Status | Filename |
|-------|-----------|--------|----------|
| Store Icon [REQUIRED] | 128×128 PNG | ✅ Ready | `extension/icons/icon-128.png` |
| Screenshot 1 [REQUIRED] | 1280×800 PNG | ✅ Ready | `assets/cws-screenshots/01-600-volume-booster-and-pitch-shifter.png` |
| Screenshot 2 [RECOMMENDED] | 1280×800 PNG | ✅ Ready | `assets/cws-screenshots/02-3band-eq-and-ab-practice-loop.png` |
| Screenshot 3 [RECOMMENDED] | 1280×800 PNG | ✅ Ready | `assets/cws-screenshots/03-multitab-audio-switcher-and-site-memory.png` |
| Small Promo Tile [RECOMMENDED] | 440×280 PNG | ✅ Ready | `assets/cws-screenshots/promo-small-440x280.png` |

### Screenshot Notes
1. **Screenshot 1 (`01-600-volume-booster-and-pitch-shifter.png`)**: Live VU level meter, 0–600% volume booster (280% with Soft Limiter ON), ±12 semitone / ±50 cent real-time pitch transposition (`-2 st · -15¢`), pitch-preserved playback speed (`0.85×`), instant presets, and CORS safety guard.
2. **Screenshot 2 (`02-3band-eq-and-ab-practice-loop.png`)**: 3-Band EQ (Bass 120 Hz, Mid 1 kHz, Treble 6 kHz), Mono Mix & Soft Limiter controls alongside the A–B Practice Loop studio with visual range bar, ±0.5s marker nudging, Jump to A, and active loop counter.
3. **Screenshot 3 (`03-multitab-audio-switcher-and-site-memory.png`)**: Multi-Tab Audio Switcher listing all playing tabs with live badges and 1-click Focus/Mute controls, per-site local memory toggle, keyboard shortcuts, and strict offline privacy guarantees.

---

## Permissions Justification

| Permission | Type | Justification |
|------------|------|---------------|
| `storage` | permissions | Persists active per-tab audio states across MV3 service worker restarts (`storage.session`), stores local UI preferences (language, theme, drawer state), and saves optional per-site audio presets (`storage.local`, never `storage.sync`) only when the user enables "Remember site". |
| `tabs` | permissions | Lists tabs currently playing audio (`tab.audible`) or under active control in the Multi-Tab Audio Switcher, lets users focus or mute noisy tabs in one click (`tabs.update`), tracks tab close/navigation events (`tabs.onRemoved`, `tabs.onUpdated`) to clear stale sessions or re-apply remembered site presets, and updates per-tab live status badges. |
| `scripting` | permissions | Injects the lightweight audio controller script (`audio-controller.js`) strictly on demand when the user opens VolPitch, invokes a keyboard shortcut, or navigates to a hostname they explicitly saved — maintaining zero static content scripts and zero idle overhead on normal tabs. |
| `http://*/*`, `https://*/*` | host_permissions | Required because three core user-facing capabilities cannot be implemented with single-click `activeTab` alone: (1) **Multi-Tab Audio Master Control & Live Status** — switching between and controlling multiple simultaneously open audio/video tabs from the Active Audio Tabs panel while maintaining live toolbar badges (`250%`, `+2st`, `A-B`) across page reloads and SPA route transitions; (2) **Per-Site Remembered Audio Presets** — automatically restoring the user's saved volume boost, pitch transposition, tempo, and EQ settings via `tabs.onUpdated` whenever they revisit a site where they enabled "Remember site", without requiring manual popup clicks on every navigation; and (3) **Global Keyboard Shortcuts on Any Media Site** — allowing `Alt+Shift+Up`, `Alt+Shift+Down`, and `Alt+Shift+0` to adjust or reset audio immediately on any user-chosen video, music, podcast, course, or intranet site. VolPitch injects zero background scripts on idle tabs until explicitly triggered by the user or matched against a user-saved site preset. |

---

## Privacy & Data Use

### Data Collection

**Does the extension collect user data?** No

VolPitch operates 100% locally on the user's device and never uses `chrome.storage.sync`. No audio streams, browsing history, tab titles, settings, or telemetry are ever transmitted off-device to the developer or any third party. Extension pages enforce `"content_security_policy": { "extension_pages": "script-src 'self'; object-src 'self'; connect-src 'self' data: blob:" }`.

| Data Type | Collected? | Transmitted Off-Device? | Purpose | Shared with Third Parties? |
|-----------|-----------|------------------------|---------|---------------------------|
| Personally identifiable info | No | No | N/A | No |
| Health info | No | No | N/A | No |
| Financial info | No | No | N/A | No |
| Authentication info | No | No | N/A | No |
| Personal communications | No | No | N/A | No |
| Location | No | No | N/A | No |
| Web history | No | No | Optional per-hostname audio preset stored strictly locally only when user checks "Remember site" | No |
| User activity | No | No | N/A | No |
| Website content | No | No | Audio is processed purely in real-time local memory; never recorded or uploaded | No |

### Data Use Certification
- [x] Data is NOT sold to third parties
- [x] Data is NOT used for purposes unrelated to the extension's core functionality
- [x] Data is NOT used for creditworthiness or lending purposes

---

## Privacy Policy

**Privacy Policy URL** [REQUIRED]
https://isot.si/volpitch/privacy/

### Hosted Privacy Policy Text

> **Privacy Policy for VolPitch**
>
> Last updated: 2026-12-31
>
> VolPitch ("VolPitch — Volume Booster, Pitch & Speed") does not collect, record, transmit, rent, or sell any audio, browsing data, or personal information.
>
> 1. **100% Local Real-Time Audio Processing**: All volume amplification, pitch shifting, equalization, playback speed adjustment, and A-B looping happen strictly in real time inside your browser's local memory. Audio is never recorded to disk or sent over any network.
> 2. **Minimal Local Preferences**: UI preferences (theme, language) and optional per-site presets (only for hostnames where you explicitly enable "Remember site") are saved exclusively in your browser's local storage.
> 3. **Zero Network Transmission & Zero Third Parties**: VolPitch contains no analytics, telemetry SDKs, accounts, remote scripts, or external API calls. Outbound network connections from extension pages are blocked at the browser level (`connect-src 'self' data: blob:`).
> 4. **User Control & Deletion**: You can reset tab controls, uncheck "Remember site" anytime, or remove all local preferences by uninstalling the extension.
> 5. **Contact**: For privacy questions, contact `hello@isot.si`.

---

## Distribution

**Visibility**: Public
**Regions**: All regions

## Developer Info

**Publisher Name** [REQUIRED]
showhoo

**Contact Email** [REQUIRED]
hello@isot.si

**Support URL / Email** [RECOMMENDED]
https://isot.si/volpitch/

**Homepage URL** [RECOMMENDED]
https://isot.si/volpitch/

---

## Version History

| Version | Date | Changes | Status |
|---------|------|---------|--------|
| 0.1.0 | 2027-01-02 | Initial Chrome Web Store MV3 release: 0–600% volume boost with soft limiter, CSP-proof 4-phase Hann pitch shifter (±12 semitones & ±50 cents) with 0ms dry bypass, 0.25x–4.00x pitch-preserving tempo control, 3-band EQ, mono mix, A-B practice loop studio, 5 one-click sound presets, live VU meter, multi-tab audio switcher, CORS safety guard, per-site local memory, and minimized Chrome permissions (redundant `activeTab` stripped). | Ready for Submission |

## Review Notes

### Known Issues / Limitations
- Browser-internal pages (`chrome://*`, `edge://*`, `about:*`, and Chrome Web Store pages) restrict extension scripting by browser policy; VolPitch displays a clear notice on those pages.
- Direct third-party cross-origin media files served without CORS headers cannot be routed through Web Audio without silent muting by browser security rules; VolPitch automatically detects this condition, keeps user audio unmuted, and keeps native volume, speed control, and A–B looping active with a transparent status banner.
- Chrome grants declared `host_permissions` at install time so the extension works immediately with no extra permission prompt; if a user manually restricts site access in `chrome://extensions`, VolPitch detects the missing access and offers a one-click `Grant Site Access` recovery button.

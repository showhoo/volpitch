# Chrome Web Store Listing — VolPitch — Volume Booster, Pitch & Speed

> Last Updated: 2027-01-01

## Store Listing

**Extension Name** [REQUIRED]
VolPitch — Volume Booster, Pitch & Speed

**Short Description** [REQUIRED]
Boost quiet videos up to 600%, shift song pitch in semitones or cents, adjust speed, EQ & A-B loop — 100% local, zero telemetry.

**Detailed Description** [REQUIRED]
Video too quiet on your laptop speakers? Practicing a song in a different key or slowing down a fast guitar solo? VolPitch combines a 600% volume booster, real-time pitch shifter, tempo controller, 3-band EQ, and A-B practice loop into one fast, 100% local audio workbench — with zero accounts, zero paywalls, and zero tracking.

Why Listeners & Musicians Choose VolPitch:
• Boost Quiet Audio Up to 600%: Raise volume smoothly on lectures, podcasts, movies, and calls, with a built-in Soft Limiter that prevents harsh speaker clipping and distortion.
• Shift Song Key & Fine-Tune Cents: Transpose any playing video or audio up or down a full octave (-12 to +12 semitones) and fine-tune ±50 cents for 432Hz tuning or slightly detuned vintage recordings. Automatically switches to zero-latency passthrough when set to 0.
• Adjust Speed Without Chipmunk Voices: Control playback tempo from 0.25x to 4.00x (with quick 0.5x, 0.75x, 1x, 1.25x, 1.5x, and 2x buttons) while keeping original pitch intact.
• A-B Loop Practice Studio: Mark point A and point B in one click, fine-nudge markers by ±0.5 seconds, track your loop count, and repeat tough musical phrases or language-shadowing clips effortlessly.
• 3-Band EQ, Mono Mix & 5 Instant Presets: Shape Bass (120Hz), Mid (1kHz), and Treble (6kHz), downmix uneven left/right audio to Mono, or switch between Flat, Voice/Lecture, Bass Boost, Night Mode, and Practice 0.75x presets in one tap.
• Multi-Tab Audio Switcher & Site Memory: See every noisy tab at a glance, jump to it or mute it in one click, and optionally remember your preferred settings per website.
• 100% Local & Private: Runs entirely inside your browser with zero external network requests, zero analytics, and zero background scripts idling on tabs you haven't boosted.

3-Step Guide:
1. Start playing any video, song, podcast, or online course.
2. Click the VolPitch toolbar icon (or press Alt+Shift+A) to boost volume, shift pitch, adjust speed, or mark an A-B loop.
3. Press R (or Alt+Shift+0) anytime to reset everything back to normal, or check "Remember settings for this site" to save your setup automatically.

Keyboard Shortcuts:
• Alt+Shift+A — Open VolPitch audio workbench
• Alt+Shift+Up / Alt+Shift+Down — Raise or lower active tab volume (±25%)
• Alt+Shift+0 — Reset active tab volume, pitch, speed, EQ & A-B loop

Support & Feedback:
Homepage: https://isot.si/volpitch/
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
| Screenshot 1 [REQUIRED] | 1280×800 PNG | ✅ Ready | `assets/store-screenshots/01-600-volume-booster-and-pitch-shifter.png` |
| Screenshot 2 [RECOMMENDED] | 1280×800 PNG | ✅ Ready | `assets/store-screenshots/02-3band-eq-and-ab-practice-loop.png` |
| Screenshot 3 [RECOMMENDED] | 1280×800 PNG | ✅ Ready | `assets/store-screenshots/03-multitab-audio-switcher-and-site-memory.png` |
| Small Promo Tile [RECOMMENDED] | 440×280 PNG | ✅ Ready | `assets/store-screenshots/promo-small-440x280.png` |

### Screenshot Notes
1. **Screenshot 1**: VolPitch popup open over a music video showing the live animated VU meter, 250% volume boost with Soft Limiter, +2 semitone pitch shift, and active toolbar badge.
2. **Screenshot 2**: Expanded 3-Band EQ (Bass/Mid/Treble + Mono Mix) and A–B Practice Loop drawer showing A/B range bar, ±0.5s nudge controls, and live loop counter.
3. **Screenshot 3**: Multi-Tab Audio Switcher listing multiple playing tabs with 1-click mute/focus and "Remember settings for this site" toggled on, shown in both Light and Dark themes.

---

## Permissions Justification

| Permission | Type | Justification |
|------------|------|---------------|
| `storage` | permissions | Persists active per-tab audio states across background worker restarts (`storage.session`), stores UI preferences (language, theme), and saves optional per-site audio presets (`storage.local`) only when the user enables "Remember settings for this site". |
| `tabs` | permissions | Lists tabs currently playing audio (`tab.audible`) in the Multi-Tab Audio Switcher, lets the user focus or mute noisy tabs in one click, and reads tab hostnames to restore user-remembered site presets. |
| `activeTab` | permissions | Enables immediate audio control on the active tab when triggered via the toolbar popup or keyboard shortcuts (`Alt+Shift+A`, `Alt+Shift+Up`, `Alt+Shift+Down`, `Alt+Shift+0`). |
| `scripting` | permissions | Injects the lightweight audio controller script strictly on demand when the user opens VolPitch, uses a shortcut, or visits a site they explicitly saved — maintaining zero idle background overhead on normal tabs. |
| `http://*/*`, `https://*/*` | host_permissions | Allows users to boost volume, transpose pitch, change playback speed, apply EQ, and practice A-B loops on any video, music, podcast, or learning website they choose, and automatically restore saved settings for sites they opt into remembering. |

---

## Privacy & Data Use

### Data Collection

**Does the extension collect user data?** No

VolPitch operates 100% locally on the user's device. No audio streams, browsing history, tab titles, settings, or telemetry are ever transmitted off-device to the developer or any third party. Extension pages enforce `"content_security_policy": { "extension_pages": "script-src 'self'; object-src 'self'; connect-src 'self' data: blob:" }`.

| Data Type | Collected? | Transmitted Off-Device? | Purpose | Shared with Third Parties? |
|-----------|-----------|------------------------|---------|---------------------------|
| Personally identifiable info | No | No | N/A | No |
| Health info | No | No | N/A | No |
| Financial info | No | No | N/A | No |
| Authentication info | No | No | N/A | No |
| Personal communications | No | No | N/A | No |
| Location | No | No | N/A | No |
| Web history | No | No | Optional per-hostname audio preset stored strictly locally only when user checks "Remember settings for this site" | No |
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
> 2. **Minimal Local Preferences**: UI preferences (theme, language) and optional per-site presets (only for hostnames where you explicitly enable "Remember settings for this site") are saved exclusively in your browser's local storage.
> 3. **Zero Network Transmission & Zero Third Parties**: VolPitch contains no analytics, telemetry SDKs, accounts, remote scripts, or external API calls. Outbound network connections from extension pages are blocked at the browser level (`connect-src 'self' data: blob:`).
> 4. **User Control & Deletion**: You can reset tab controls, uncheck "Remember settings for this site" anytime, or remove all local preferences by uninstalling the extension.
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
| 0.1.0 | 2027-01-01 | Initial dual-browser MV3 release: 0–600% volume boost with soft limiter, CSP-proof 4-phase Hann pitch shifter (±12 semitones & ±50 cents) with 0ms dry bypass, 0.25x–4.00x pitch-preserving tempo control, 3-band EQ, mono mix, A-B practice loop studio, 5 one-click sound presets, live VU meter, multi-tab audio switcher, CORS safety guard, and per-site memory (52/52 tests PASS, `web-ext lint` 0/0/0). | Ready for Submission |

## Review Notes

### Known Issues / Limitations
- Browser-internal pages (`chrome://*`, `edge://*`, `about:*`, and Chrome Web Store pages) restrict extension scripting by browser policy; VolPitch displays a clear notice on those pages.
- Direct third-party cross-origin media files served without CORS headers cannot be routed through Web Audio without silent muting by browser security rules; VolPitch automatically detects this condition, keeps user audio unmuted, and keeps native volume, speed control, and A–B looping active with a transparent status banner.

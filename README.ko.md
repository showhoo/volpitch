<p align="center"><img src="extension/icons/icon-128.png" width="96" alt="VolPitch"></p>

<h1 align="center">VolPitch (音扬)</h1>

<p align="center"><a href="README.md">English</a> · <a href="README.zh-CN.md">简体中文</a> · <a href="README.ja.md">日本語</a> · <b><a href="README.ko.md">한국어</a></b> · <a href="README.de.md">Deutsch</a> · <a href="README.fr.md">Français</a> · <a href="README.es.md">Español</a></p>

> **영상 소리가 너무 작나요? 다른 키로 노래나 악기를 연습하고 싶으신가요? 최대 600% 볼륨 증폭, 실시간 피치 시프트, 배속, 3밴드 EQ, A–B 구간 반복을 100% 로컬·무추적으로 제공합니다.**

**VolPitch (音扬)**(`volpitch@isot.si`)은 **Firefox 140.0+**(데스크톱 및 Android `142.0+`)와 **Chrome / Edge 120+**용 100% 로컬·제로 텔레메트리 Manifest V3 오디오 워크벤치 확장 프로그램입니다.

<p align="center"><b><a href="https://microsoftedge.microsoft.com/addons/detail/jollfkijokhhnfajphpcgcllkpcbjnnd">Microsoft Edge에 설치</a></b> · <a href="https://isot.si/volpitch/">홈페이지</a> · <a href="BUILD.md">AMO 빌드 가이드</a> · <a href="CHROMEWEBSTORE.md">Chrome 웹 스토어 명세</a> · <a href="LICENSE">라이선스</a></p>

---

## 3단계 빠른 시작

1. 브라우저에서 동영상, 음악, 팟캐스트 또는 온라인 강의를 재생합니다.
2. 도구 모음의 **VolPitch** 아이콘(또는 `Alt+Shift+A`)을 클릭해 볼륨, 반음/센트 피치, 속도, 프리셋 또는 A–B 구간 반복을 조절합니다.
3. 언제든 `R`(또는 `Alt+Shift+0`)을 눌러 기본값으로 초기화하거나 **이 사이트 설정 기억**을 켜서 자동 복원할 수 있습니다.

---

## 핵심 기능

- **0%–600% 볼륨 부스터 + 소프트 리미터**: 최대 `6.0×` 게인 증폭, 클리핑 방지 컴프레서(`-1 dB`, `12:1`), 실시간 Canvas VU 미터.
- **CSP 안전 4위상 한(Hann) 윈도우 피치 시프터**: `±12` 반음 및 `±50` 센트 미세 조율(`432 Hz` 대응). `AudioWorklet` 없이 순수 네이티브 Web Audio 노드만으로 정확한 단위 게인(`1.000`)을 유지하며, `0 st / 0¢`에서 `0 ms` 바이패스.
- **음정 유지 배속 (`0.25×–4.00×`)**: `preservesPitch = true` 고정 및 플레이어 속도 초기화 방지.
- **A–B 구간 반복 연습실**: 원클릭 A/B 지정, `±0.5 s` 미세 조정, A 지점 이동 및 반복 횟수 표시.
- **3밴드 EQ · 모노 믹스 · 5종 프리셋**: `120 Hz` / `1 kHz` / `6 kHz`(`±12 dB`), 모노 다운믹스, `Flat` / `Voice` / `Bass` / `Night` / `Practice 0.75×`.
- **멀티탭 오디오 스위처 & CORS 안전 가드**: 소리 나는 탭 즉시 이동/음소거, 교차 출처 미검증 미디어 무음 방지 자동 폴백.

## 단축키

- `Alt+Shift+A` — VolPitch 열기
- `Alt+Shift+Up` / `Alt+Shift+Down` — 볼륨 `+25%` / `-25%`
- `Alt+Shift+0` (또는 팝업에서 `R`) — 전체 초기화

## 소스에서 빌드 및 테스트

**Node.js >= 22.0.0** (런타임 의존성 없음):

```bash
npm install
npm run check
```

- [https://isot.si/volpitch/](https://isot.si/volpitch/) · [MIT License](LICENSE) © 2026 [showhoo](https://github.com/showhoo)

<p align="center"><img src="extension/icons/icon-128.png" width="96" alt="VolPitch"></p>

<h1 align="center">VolPitch (音扬)</h1>

<p align="center"><a href="README.md">English</a> · <a href="README.zh-CN.md">简体中文</a> · <b><a href="README.ja.md">日本語</a></b> · <a href="README.ko.md">한국어</a> · <a href="README.de.md">Deutsch</a> · <a href="README.fr.md">Français</a> · <a href="README.es.md">Español</a></p>

> **動画の音量が小さい？曲のキーを変えて練習したい？最大 600% 音量ブースト、リアルタイム音程シフト、速度調整、3 バンド EQ、A–B ループを 100% ローカル・ゼロテレメトリで。**

**VolPitch (音扬)**（`volpitch@isot.si`）は **Firefox 140.0+**（デスクトップ & Android `142.0+`）および **Chrome / Edge 120+** 向けの 100% ローカル・ゼロテレメトリ Manifest V3 オーディオワークベンチ拡張機能です。厳しい CSP を持つ動画・音楽サイトでも確実に動作する純ネイティブ Web Audio エンジンを採用しています。

<p align="center"><b><a href="https://microsoftedge.microsoft.com/addons/detail/jollfkijokhhnfajphpcgcllkpcbjnnd">Microsoft Edge でインストール</a></b> · <a href="https://isot.si/volpitch/">ホームページ</a> · <a href="BUILD.md">AMO ビルド手順</a> · <a href="CHROMEWEBSTORE.md">Chrome Web Store 仕様</a> · <a href="LICENSE">ライセンス</a></p>

---

## 3 ステップですぐ使える

1. ブラウザで動画・音楽・ポッドキャスト・オンライン講座を再生します。
2. ツールバーの **VolPitch** アイコン（または `Alt+Shift+A`）をクリックし、音量・キー（半音／セント）・再生速度・プリセット・A–B ループを調整します。
3. いつでも `R`（または `Alt+Shift+0`）でフラット状態にリセットでき、「このサイトの設定を記憶」にチェックを入れれば次回も自動復元されます。

---

## 主な機能

- **最大 600% 音量ブースト & ソフトリミッター**：講義や映画の小音量を最大 `6.0×` まで明瞭に増幅。`-1 dB` 閾値・`12:1` 比率のソフトリミッターとリアルタイム Canvas VU メーターで音割れを防止。
- **厳格 CSP 耐性 4 位相ハン窓ピッチシフター**：`±12` 半音（±1 オクターブ）と `±50` セント微調整（`432 Hz` チューニングやビンテージ音源に最適）。`AudioWorklet` を使わず 8 チャンネル位相同期ネイティブ Web Audio ノードのみで実装（4 位相ハン窓合計が全サンプルで厳密に `1.000`）。`0 st / 0¢` では `0 ms` バイパス。
- **ピッチ維持 再生速度（`0.25×–4.00×`）**：`preservesPitch = true` を維持し、プレーヤー側の速度リセットにも対応。
- **A–B ループ練習スタジオ**：ワンクリックで A / B 設定、`±0.5 s` 微調整、A へジャンプ、ループ回数表示。
- **3 バンド EQ・モノラルミックス・5 プリセット**：`120 Hz` / `1 kHz` / `6 kHz`（`±12 dB`）、モノラル切替、`Flat` / `Voice` / `Bass` / `Night` / `Practice 0.75×`。
- **マルチタブ音声切替 & CORS 保護ガード**：再生中タブの一覧・フォーカス・ミュートに加え、未検証クロスオリジン音源では無音化を避けて速度・A–B ループを安全継続します。

## ショートカット

- `Alt+Shift+A`：VolPitch を開く
- `Alt+Shift+Up` / `Alt+Shift+Down`：音量 `+25%` / `-25%`
- `Alt+Shift+0`（またはポップアップ内 `R`）：すべてリセット

## ソースからビルド・検証

**Node.js >= 22.0.0**（ランタイム依存なし）：

```bash
npm install
npm run check
```

- [https://isot.si/volpitch/](https://isot.si/volpitch/) · [MIT License](LICENSE) © 2026 [showhoo](https://github.com/showhoo)

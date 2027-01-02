<p align="center"><img src="extension/icons/icon-128.png" width="96" alt="VolPitch 音扬"></p>

<h1 align="center">音扬 VolPitch</h1>

<p align="center"><a href="README.md">English</a> · <b><a href="README.zh-CN.md">简体中文</a></b> · <a href="README.ja.md">日本語</a> · <a href="README.ko.md">한국어</a> · <a href="README.de.md">Deutsch</a> · <a href="README.fr.md">Français</a> · <a href="README.es.md">Español</a></p>

> **网课电影声音太小听不清？想给歌曲升降调、慢放复读练琴？一键放大音量到 600% 且自动防破音，支持 ±12 半音升降调、0.25×–4× 变速不变声、三段均衡器与 A–B 循环 —— 免费本地运行，零广告零追踪。**

**音扬 VolPitch** 把平时要装三四个插件才能凑齐的网页音频工具合二为一：**600% 音量放大（防爆音）** + **实时升降调** + **变速不变声** + **三段音效** + **A–B 循环复读**，原生支持 **Firefox 140+**（桌面与 Android 142+）及 **Chrome / Edge 120+**。

<p align="center"><b><a href="https://microsoftedge.microsoft.com/addons/detail/jollfkijokhhnfajphpcgcllkpcbjnnd">Microsoft Edge 商店安装</a></b> · <a href="https://isot.si/zh/volpitch/">产品主页</a> · <a href="https://isot.si/zh/volpitch/privacy/">隐私政策</a> · <a href="BUILD.md">构建说明</a> · <a href="CHROMEWEBSTORE.md">商店说明</a> · <a href="LICENSE">MIT 协议</a></p>

---

## 界面预览

<p align="center">
  <img src="assets/store-screenshots/01-600-volume-booster-and-pitch-shifter.png" alt="音扬 VolPitch 600% 音量放大、实时电平表与升降调" width="880" />
</p>

| 三段均衡器 + A–B 循环复读 | 发声标签页切换 + 按网站记住 |
| :---: | :---: |
| <img src="assets/store-screenshots/02-3band-eq-and-ab-practice-loop.png" alt="三段均衡器与 A-B 循环复读" width="430" /> | <img src="assets/store-screenshots/03-multitab-audio-switcher-and-site-memory.png" alt="发声标签页切换与按站点记住偏好" width="430" /> |

---

## 三步上手

1. **播放声音**：正常打开 B 站、YouTube、网课、播客或任何音乐网页。
2. **随手调节**：点工具栏 **VolPitch**（或按 `Alt+Shift+A`），拖动音量到最高 600%，按 `-1 / +1` 升降半音、调倍速，或设 A/B 点循环复读。
3. **一键还原或记住网站**：按 `R`（或 `Alt+Shift+0`）秒回原声；勾选「记住当前站点」后，下次打开声音小的网课网站会自动帮你调好。

---

## 它帮你解决什么麻烦？

| 常见痛点 | 音扬怎么解决 |
|---|---|
| **笔记本看网课/老电影声音太小** | 音量最高放大至 600%，内置防爆音保护不破音不刺耳，带「人声网课 / 夜间护耳」等 5 组一键预设 |
| **原唱太高唱不上去、伴奏调不对** | 一键升降 ±12 个半音（整八度）与 ±50 音分微调，归零自动零延迟直通原声 |
| **扒吉他谱或练外语跟读太快** | 0.25×–4× 变速不变声（不出现花栗鼠音），A–B 精准循环复读且支持 ±0.5 秒微调，切歌自动清空旧循环 |
| **开了一堆网页找不到哪页在出声** | 弹窗一眼列出全部发声标签页，一键跳转过去或静音 |
| **担心音效插件卡浏览器或偷录音** | 仅在内存中实时调音、绝不录音不联网，普通网页零后台驻留，且遇到跨域保护音轨不会误静音 |

---

## 快捷键

| 操作 | 默认快捷键 |
|---|---|
| 打开音扬弹窗 | `Alt+Shift+A` |
| 增减当前页音量（`±25%`） | `Alt+Shift+Up` / `Alt+Shift+Down` |
| 一键还原原声 | `Alt+Shift+0`（弹窗内直接按 `R`） |

---

## 本地构建与浏览器加载

需 **Node.js >= 22.0.0**（零运行时依赖）：

```bash
npm install
npm run check
```

- **Firefox 140+**：`about:debugging#/runtime/this-firefox` → 临时载入附加组件 → 选择 `dist-firefox/manifest.json`
- **Microsoft Edge（商店一键安装）**：[前往 Microsoft Edge 扩展商店安装](https://microsoftedge.microsoft.com/addons/detail/jollfkijokhhnfajphpcgcllkpcbjnnd)
- **Chrome / Edge 120+（本地加载）**：`chrome://extensions` → 开启开发者模式 → 加载已解压的扩展程序 → 选择 `dist-chromium/`

<details>
<summary><b>开发者与审核员技术规格（点击展开）</b></summary>

- **抗严格 CSP 的纯原生变调**：4 相位汉宁窗延迟线（零 `AudioWorklet` 失效、归零 `0 ms` 直通、6 采样率 8k–192kHz 压测通过）。
- **CORS 防静音护盾**：自动识别无 CORS 头的跨域直链媒体，不误静音并保持倍速与 A–B 循环可用。
- **极简权限与离线隔离**：仅申请 `storage`、`tabs`、`activeTab`、按需 `scripting` 与 `http(s)://*/*`（不申请下载/Cookie/历史/`tabCapture`）；离线 CSP + Firefox `data_collection_permissions: ["none"]`；`52/52` 测试通过，`web-ext lint` `0/0/0`。

</details>

---

## 主页与协议

- **中文主页**：[https://isot.si/zh/volpitch/](https://isot.si/zh/volpitch/) · **隐私政策**：[https://isot.si/zh/volpitch/privacy/](https://isot.si/zh/volpitch/privacy/)
- **开源协议**：[MIT License](LICENSE) © 2026 [showhoo](https://github.com/showhoo)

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

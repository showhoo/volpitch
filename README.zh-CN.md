<p align="center"><img src="extension/icons/icon-128.png" width="96" alt="VolPitch 音扬"></p>

<h1 align="center">VolPitch (音扬)</h1>

<p align="center"><a href="README.md">English</a> · <b><a href="README.zh-CN.md">简体中文</a></b> · <a href="README.ja.md">日本語</a> · <a href="README.ko.md">한국어</a> · <a href="README.de.md">Deutsch</a> · <a href="README.fr.md">Français</a> · <a href="README.es.md">Español</a></p>

> **网页视频声音太小？练歌或扒谱想升降调、慢放复读？最高 600% 音量放大、实时无爆音变调、变速不变调、3 段均衡器与 A–B 循环 —— 100% 本地运行，零遥测。**

**VolPitch (音扬)**（`volpitch@isot.si`）是一款 100% 本地、零遥测的 Manifest V3 浏览器扩展，原生支持 **Firefox 140.0+**（桌面端与 Android `142.0+`）及 **Chrome / Edge 120+**。它将 **600% 音量放大器** 与 **实时升降调、倍速、3 段均衡器和 A–B 练琴循环复读台** 合二为一，采用抗严格站点 CSP 的纯原生 Web Audio DSP 引擎，普通网页零闲置后台开销。

<p align="center"><a href="https://isot.si/zh/volpitch/">产品主页</a> · <a href="BUILD.md">AMO 构建指南</a> · <a href="CHROMEWEBSTORE.md">Chrome 商店规范</a> · <a href="LICENSE">开源协议</a></p>

---

## 三步上手

1. 在浏览器中播放任意视频、音乐、播客或网课。
2. 点击工具栏 **VolPitch** 图标（或按 `Alt+Shift+A`），自由放大音量、升降半音/微调音分、调整倍速、切换音效预设或设置 A–B 循环复读。
3. 随时按 `R`（或 `Alt+Shift+0`）一键还原原声，也可勾选 **记住当前站点的音频设置**，下次访问自动恢复。

---

## 核心功能与技术亮点

| 模块 | 使用体验与底层架构 |
|---|---|
| **0%–600% 音量放大 + 软限幅防爆音** | 最高 `6.0×` 线性增益，轻松听清声音偏小的网课、电影与播客；内置可开关 `DynamicsCompressorNode` 软限幅器（`-1 dB` 阈值、`12:1` 压缩比）与实时 Canvas 电平表（RMS + 峰值保持 + 削波告警） |
| **抗严格 CSP 的 4 相位汉宁窗变调器** | 支持 `-12` 至 `+12` 半音（±1 八度）及 `-50` 至 `+50` 音分微调（适配 `432 Hz` 或偏音老录音）。完全基于原生 Web Audio 节点（单 8 通道相位锁定 `AudioBufferSourceNode` + `ChannelSplitterNode(8)` + 4 路 `DelayNode` + 4 路归一化 `0.5·sin²(πφ)` 汉宁窗，采样和恒等于 `1.000`），彻底规避 YouTube / Spotify / Bilibili 的 `AudioWorklet` CSP 拦截；归零自动切换 `0 ms` 无损直通 |
| **变速不变调（`0.25×–4.00×`）** | `0.05×` 步进滑块与 `0.5×` / `0.75×` / `1×` / `1.25×` / `1.5×` / `2×` 快捷档，显式锁定 `preservesPitch = true` 并抵御网页播放器切集重置倍速 |
| **A–B 循环练琴 / 外语跟读室** | 一键设 A、设 B、开/关循环、跳回 A 点、清除、`±0.5 s` 边界微调、可视化进度条与实时循环计数 |
| **3 段均衡器 + 单声道 + 5 组预设** | `120 Hz` 低频、`1 kHz` 中频、`6 kHz` 高频（`-12 dB` 至 `+12 dB`），无爆音 `0.5·(L+R)` 单声道混缩，以及 `原声`、`人声网课`、`重低音`、`夜间护耳`、`练琴 0.75×` 一键预设 |
| **发声标签页切换与站点记忆** | 一览所有发声中或已接管的标签页，支持一键聚焦跳转与静音；工具栏角标实时呈现生效状态（`250%`、`+2st`、`1.5x`、`AB`）；按域名本地保存偏好 |
| **CORS 防静音护盾与零闲置开销** | 通过 `scripting.executeScript` 严格按需注入（未启用的普通标签页 0 字节驻留）。接入前自动检测跨域媒体安全性，绝不误将未带 CORS 头的外链音频变静音，自动降级为原生音量/倍速 + A–B 循环并给出诚实提示 |

---

## 键盘快捷键

| 操作 | 默认快捷键 |
|---|---|
| 打开 VolPitch 音扬工作台 | `Alt+Shift+A` |
| 提高当前标签页音量（`+25%`） | `Alt+Shift+Up` |
| 降低当前标签页音量（`-25%`） | `Alt+Shift+Down` |
| 一键复位全部音频控制 | `Alt+Shift+0`（或在弹窗内按 `R`） |

---

## 从源码构建、测试与打包

环境要求：**Node.js >= 22.0.0**（无需原生二进制库、无需 Python、零运行时 npm 依赖）：

```bash
npm install
npm run check
```

将依次执行 TypeScript 严格检查、未压缩 `esbuild` 打包（`minify: false`, `keepNames: true`）、纯 Node DSP / AMO 合规测试、基于真实合成 WAV `<audio>` 的无头 Chromium CDP 端到端测试与确定性打包，产物位于 `dist-extension/`：

- `dist-extension/volpitch-firefox-0.1.0.xpi` — Mozilla Firefox `140.0+`（桌面端与 Android `142.0+`）MV3 安装包
- `dist-extension/volpitch-firefox-0.1.0-source.zip` — AMO 审核源码复现包
- `dist-extension/volpitch-chromium-0.1.0.zip` — Chrome / Edge `120+` MV3 安装包

---

## 浏览器本地加载

- **Firefox 140+**：打开 `about:debugging#/runtime/this-firefox` →「临时载入附加组件…」→ 选择 `dist-firefox/manifest.json`。
- **Chrome / Edge 120+**：打开 `chrome://extensions` → 开启「开发者模式」→「加载已解压的扩展程序」→ 选择 `dist-chromium/`。

---

## 隐私、安全与 AMO 合规

- **内核级离线 CSP**：`"extension_pages": "script-src 'self'; object-src 'self'; connect-src 'self' data: blob:"` 从内核层禁止扩展页面外联。
- **零数据采集声明**：Firefox 清单显式声明 `data_collection_permissions: { required: ["none"] }`，零统计、零遥测、零账号、零云端。
- **极简权限**：仅申请 `storage`、`tabs`、`activeTab`、`scripting` 与 `http(s)://*/*`，不申请 `downloads`、`cookies`、`history` 或 `tabCapture`。
- **纯净可读代码**：零 `eval()`、零 `new Function()`、零 `.innerHTML`、零内联脚本/事件、零外部 CDN 地址。

---

## 主页与开源协议

- **产品主页**：[https://isot.si/zh/volpitch/](https://isot.si/zh/volpitch/)
- **AMO 构建指南**：[BUILD.md](BUILD.md)
- **Chrome 商店规范**：[CHROMEWEBSTORE.md](CHROMEWEBSTORE.md)
- **开源协议**：[MIT License](LICENSE) © 2026 [showhoo](https://github.com/showhoo)

## 维护方

<p>
  <a href="https://isot.si/">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://isot.si/assets/brand/badge-maintained-dark.svg">
      <source media="(prefers-color-scheme: light)" srcset="https://isot.si/assets/brand/badge-maintained-light.svg">
      <img alt="Powered by isot.si" src="https://isot.si/assets/brand/badge-maintained-dark.svg" height="28">
    </picture>
  </a>
</p>

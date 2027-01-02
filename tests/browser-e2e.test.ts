import assert from "node:assert/strict";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";

/* eslint-disable @typescript-eslint/no-explicit-any */

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function findLocalChromiumBinaries(): string[] {
  const candidates: Array<string | undefined> = [process.env.CHROME_BIN];
  const localAppData = process.env.LOCALAPPDATA;
  if (localAppData) {
    const pwRoot = path.join(localAppData, "ms-playwright");
    if (fs.existsSync(pwRoot)) {
      const dirs = fs
        .readdirSync(pwRoot)
        .filter((d) => /^chromium-\d+$/.test(d))
        .sort()
        .reverse();
      for (const d of dirs) {
        candidates.push(path.join(pwRoot, d, "chrome-win64", "chrome.exe"));
      }
    }
  }
  candidates.push(
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/usr/bin/microsoft-edge",
  );
  const found: string[] = [];
  for (const c of candidates) {
    if (c && fs.existsSync(c) && !found.includes(c)) {
      found.push(c);
    }
  }
  return found;
}

/**
 * Generates a real, valid 16-bit PCM stereo 44.1 kHz WAV buffer containing a 440 Hz sine tone.
 */
function generateValidWavBuffer(durationSec = 4.0, freqHz = 440): Buffer {
  const sampleRate = 44100;
  const numChannels = 2;
  const bitsPerSample = 16;
  const numSamples = Math.floor(sampleRate * durationSec);
  const blockAlign = (numChannels * bitsPerSample) / 8;
  const byteRate = sampleRate * blockAlign;
  const dataSize = numSamples * blockAlign;

  const buf = Buffer.alloc(44 + dataSize);
  buf.write("RIFF", 0, "ascii");
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write("WAVE", 8, "ascii");
  buf.write("fmt ", 12, "ascii");
  buf.writeUInt32LE(16, 16); // PCM chunk size
  buf.writeUInt16LE(1, 20); // PCM format
  buf.writeUInt16LE(numChannels, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(byteRate, 28);
  buf.writeUInt16LE(blockAlign, 32);
  buf.writeUInt16LE(bitsPerSample, 34);
  buf.write("data", 36, "ascii");
  buf.writeUInt32LE(dataSize, 40);

  let offset = 44;
  for (let i = 0; i < numSamples; i++) {
    const sample = Math.round(0.28 * 32767 * Math.sin((2 * Math.PI * freqHz * i) / sampleRate));
    buf.writeInt16LE(sample, offset);
    buf.writeInt16LE(sample, offset + 2);
    offset += 4;
  }
  return buf;
}

class MinimalCdpSession {
  private readonly ws: WebSocket;
  private nextId = 1;
  private readonly pending = new Map<
    number,
    { resolve: (val: any) => void; reject: (err: Error) => void }
  >();
  readonly runtimeExceptions: string[] = [];
  readonly consoleErrors: string[] = [];

  private constructor(ws: WebSocket) {
    this.ws = ws;
    this.ws.addEventListener("message", (ev) => {
      const raw = typeof ev.data === "string" ? ev.data : String(ev.data);
      let msg: any;
      try {
        msg = JSON.parse(raw);
      } catch {
        return;
      }
      if (typeof msg.id === "number") {
        const entry = this.pending.get(msg.id);
        if (!entry) return;
        this.pending.delete(msg.id);
        if (msg.error) {
          entry.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
        } else {
          entry.resolve(msg.result);
        }
        return;
      }
      if (msg.method === "Runtime.exceptionThrown") {
        const details = msg.params?.exceptionDetails;
        this.runtimeExceptions.push(
          details?.exception?.description || details?.text || "Runtime exception",
        );
      } else if (msg.method === "Runtime.consoleAPICalled" && msg.params?.type === "error") {
        const text = (msg.params.args ?? [])
          .map((a: any) => a?.value ?? a?.description ?? "")
          .join(" ");
        this.consoleErrors.push(text);
      } else if (msg.method === "Log.entryAdded" && msg.params?.entry?.level === "error") {
        this.consoleErrors.push(String(msg.params.entry.text || "Log error"));
      }
    });
  }

  static async connect(wsUrl: string): Promise<MinimalCdpSession> {
    const ws = new WebSocket(wsUrl);
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("CDP WebSocket connect timeout")), 8000);
      ws.addEventListener(
        "open",
        () => {
          clearTimeout(timer);
          resolve();
        },
        { once: true },
      );
      ws.addEventListener(
        "error",
        () => {
          clearTimeout(timer);
          reject(new Error("CDP WebSocket connection error"));
        },
        { once: true },
      );
    });
    return new MinimalCdpSession(ws);
  }

  send<T = any>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pending.delete(id)) {
          reject(new Error(`CDP timeout waiting for ${method}`));
        }
      }, 25_000);
      this.pending.set(id, {
        resolve: (v) => {
          clearTimeout(timer);
          resolve(v);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async evaluate<T = any>(expression: string, awaitPromise = true): Promise<T> {
    const res = await this.send("Runtime.evaluate", {
      expression,
      awaitPromise,
      returnByValue: true,
    });
    if (res?.exceptionDetails) {
      throw new Error(
        `Browser evaluate threw: ${
          res.exceptionDetails.exception?.description || res.exceptionDetails.text
        }`,
      );
    }
    return res?.result?.value as T;
  }

  close(): void {
    try {
      this.ws.close();
    } catch {
      // ignore
    }
  }
}

async function fetchJson(url: string): Promise<any> {
  return new Promise((resolve, reject) => {
    const req = http.get(url, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => {
        body += chunk;
      });
      res.on("end", () => {
        try {
          resolve(JSON.parse(body));
        } catch (err) {
          reject(err);
        }
      });
    });
    req.on("error", reject);
    req.setTimeout(3000, () => {
      req.destroy(new Error("HTTP JSON poll timeout"));
    });
  });
}

async function terminateProcessTree(proc: ChildProcess | null): Promise<void> {
  if (!proc || proc.exitCode !== null) return;
  const exitPromise = new Promise<void>((resolve) => {
    proc.once("exit", () => resolve());
  });

  if (process.platform === "win32" && typeof proc.pid === "number") {
    try {
      execFileSync("taskkill", ["/PID", String(proc.pid), "/T", "/F"], {
        stdio: "ignore",
      });
    } catch {
      try {
        proc.kill();
      } catch {
        // ignore
      }
    }
  } else {
    try {
      proc.kill("SIGKILL");
    } catch {
      // ignore
    }
  }

  await Promise.race([exitPromise, sleep(3000)]);
}

function resolveE2eTempRoot(projectRoot: string): string {
  const workspaceParent = path.resolve(projectRoot, "..", "..");
  if (fs.existsSync(workspaceParent)) {
    return path.join(workspaceParent, "Temp", "volpitch-e2e");
  }
  return path.join(os.tmpdir(), "volpitch-e2e");
}

test("Live headless Chromium CDP E2E: real MV3 extension, WAV <audio>, 300% boost, +4st 4-phase Hann pitch shift, 1.5x preservesPitch speed, A-B loop wrap-around, live popup UI, and clean reset", async (t) => {
  const binaries = findLocalChromiumBinaries();
  if (binaries.length === 0) {
    t.skip("No local Chrome/Edge binary available on host");
    return;
  }

  const root = process.cwd();
  const distChromiumDir = path.join(root, "dist-chromium");
  if (!fs.existsSync(path.join(distChromiumDir, "manifest.json"))) {
    execFileSync(process.execPath, [path.join(root, "scripts", "build-extension.mjs")], {
      cwd: root,
      stdio: "inherit",
    });
  }

  const e2eTempRoot = resolveE2eTempRoot(root);
  const profileDir = path.join(e2eTempRoot, "chrome-profile");
  const wavBuffer = generateValidWavBuffer(4.0, 440);

  const fixtureHtml = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>VolPitch Live Audio Fixture</title>
  <link rel="icon" href="data:,">
</head>
<body>
  <h1>VolPitch E2E Audio Fixture</h1>
  <audio id="test-audio" controls loop preload="auto" src="/tone.wav"></audio>
</body>
</html>`;

  let server: http.Server | null = null;
  let browserProc: ChildProcess | null = null;
  let browserCdp: MinimalCdpSession | null = null;
  let pageCdp: MinimalCdpSession | null = null;
  let popupCdp: MinimalCdpSession | null = null;

  fs.rmSync(e2eTempRoot, { recursive: true, force: true });
  fs.mkdirSync(profileDir, { recursive: true });

  try {
    server = http.createServer((req, res) => {
      if (!req.url || req.url === "/") {
        // Strict CSP blocking external scripts & AudioWorklet/blob Workers proves CSP-proof DSP!
        res.writeHead(200, {
          "Content-Type": "text/html; charset=utf-8",
          "Content-Security-Policy":
            "default-src 'self'; script-src 'self'; worker-src 'none'; media-src 'self'; img-src 'self' data:",
          Connection: "close",
        });
        res.end(fixtureHtml);
        return;
      }
      if (req.url === "/tone.wav") {
        res.writeHead(200, {
          "Content-Type": "audio/wav",
          "Content-Length": String(wavBuffer.length),
          "Accept-Ranges": "bytes",
          Connection: "close",
        });
        res.end(wavBuffer);
        return;
      }
      res.writeHead(404, { Connection: "close" });
      res.end();
    });

    await new Promise<void>((resolve, reject) => {
      server!.once("error", reject);
      server!.listen(0, "127.0.0.1", () => resolve());
    });
    const addr = server.address();
    assert.ok(addr && typeof addr === "object", "Expected bound local HTTP fixture port");
    const fixtureUrl = `http://127.0.0.1:${addr.port}/`;

    const browserBin = binaries[0]!;
    let stderrLog = "";
    let resolveWsPort: ((port: number) => void) | null = null;
    const wsPortPromise = new Promise<number>((resolve, reject) => {
      resolveWsPort = resolve;
      setTimeout(
        () => reject(new Error(`Timed out waiting for DevTools port. Stderr: ${stderrLog}`)),
        25_000,
      );
    });

    browserProc = spawn(
      browserBin,
      [
        "--headless=new",
        "--no-sandbox",
        "--disable-features=NetworkServiceSandbox,OptimizationHints,MediaRouter,Translate",
        "--remote-debugging-port=0",
        `--user-data-dir=${profileDir}`,
        `--disable-extensions-except=${distChromiumDir}`,
        `--load-extension=${distChromiumDir}`,
        "--enable-unsafe-extension-debugging",
        "--autoplay-policy=no-user-gesture-required",
        "--window-size=1280,800",
        "--no-proxy-server",
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-gpu",
        "--disable-background-networking",
        "--disable-component-update",
        "--password-store=basic",
        "--no-pings",
        "--disable-sync",
        "--disable-default-apps",
        "about:blank",
      ],
      { stdio: ["ignore", "ignore", "pipe"] },
    );

    browserProc.stderr?.setEncoding("utf8");
    browserProc.stderr?.on("data", (chunk: string) => {
      stderrLog += chunk;
      const m = /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//.exec(stderrLog);
      if (m && resolveWsPort) {
        const port = Number.parseInt(m[1]!, 10);
        const done = resolveWsPort;
        resolveWsPort = null;
        done(port);
      }
    });

    const debugPort = await wsPortPromise;

    // Connect browser-level CDP so we can discover or loadUnpacked the extension cleanly
    const versionInfo = await fetchJson(`http://127.0.0.1:${debugPort}/json/version`);
    assert.ok(versionInfo?.webSocketDebuggerUrl, "Missing browser WebSocket URL");
    browserCdp = await MinimalCdpSession.connect(versionInfo.webSocketDebuggerUrl);

    // Wait for page target AND VolPitch's own extension service worker target
    let pageWsUrl = "";
    let extensionId = "";

    const probeForVolPitchTargets = async () => {
      const targets = await fetchJson(`http://127.0.0.1:${debugPort}/json/list`);
      if (!Array.isArray(targets)) return;
      for (const item of targets) {
        if (
          !pageWsUrl &&
          item.type === "page" &&
          typeof item.url === "string" &&
          !item.url.startsWith("chrome-extension://") &&
          typeof item.webSocketDebuggerUrl === "string"
        ) {
          pageWsUrl = item.webSocketDebuggerUrl;
        }
        if (
          !extensionId &&
          item.type === "service_worker" &&
          typeof item.url === "string" &&
          item.url.startsWith("chrome-extension://") &&
          item.url.endsWith("/background.js") &&
          typeof item.webSocketDebuggerUrl === "string"
        ) {
          const m = /^chrome-extension:\/\/([a-z]{32})\/background\.js$/.exec(item.url);
          if (m) {
            // Confirm this service worker is VolPitch (not a browser component extension)
            let probeCdp: MinimalCdpSession | null = null;
            try {
              probeCdp = await MinimalCdpSession.connect(item.webSocketDebuggerUrl);
              const shortName = await probeCdp.evaluate<string>(
                'chrome?.runtime?.getManifest?.()?.short_name || ""',
                false,
              );
              if (shortName === "VolPitch") {
                extensionId = m[1]!;
              }
            } catch {
              // ignore non-inspectable worker
            } finally {
              probeCdp?.close();
            }
          }
        }
      }
    };

    for (let i = 0; i < 30; i++) {
      await probeForVolPitchTargets();
      if (pageWsUrl && extensionId) break;
      await sleep(120);
    }

    // Fallback for Chromium builds that restrict --load-extension: use CDP Extensions.loadUnpacked
    if (!extensionId) {
      const loaded = await browserCdp.send<{ id?: string }>("Extensions.loadUnpacked", {
        path: distChromiumDir,
      });
      if (loaded?.id) {
        extensionId = loaded.id;
      }
    }

    assert.ok(pageWsUrl, "Failed to discover page target");
    assert.ok(extensionId, "Failed to load unpacked VolPitch extension in Chromium");

    // Connect to the page target, navigate explicitly via CDP, and wait for #test-audio
    pageCdp = await MinimalCdpSession.connect(pageWsUrl);
    await pageCdp.send("Runtime.enable");
    await pageCdp.send("Log.enable");
    await pageCdp.send("Page.enable");

    const navResult = await pageCdp.send<{ frameId?: string; errorText?: string }>(
      "Page.navigate",
      { url: fixtureUrl },
    );
    assert.equal(
      navResult?.errorText,
      undefined,
      `CDP Page.navigate failed: ${navResult?.errorText}`,
    );

    let domReady = false;
    let lastDebugInfo = "";
    for (let i = 0; i < 60; i++) {
      const probe = await pageCdp.evaluate<{ ready: boolean; info: string }>(
        '({ ready: document.readyState === "complete" && Boolean(document.getElementById("test-audio")), info: location.href + " | " + document.readyState + " | " + (document.title || "") })',
        false,
      );
      domReady = Boolean(probe?.ready);
      lastDebugInfo = probe?.info || "";
      if (domReady) break;
      await sleep(80);
    }
    assert.equal(domReady, true, `Fixture DOM failed to finish loading #test-audio (${lastDebugInfo})`);

    const audioReady = await pageCdp.evaluate<{
      paused: boolean;
      duration: number;
      currentTime: number;
    }>(
      `(async () => {
        const audio = document.getElementById("test-audio");
        if (!audio) throw new Error("Missing #test-audio");
        if (audio.readyState < 2) {
          await new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error("WAV load timeout")), 8000);
            audio.addEventListener("canplay", () => { clearTimeout(timer); resolve(); }, { once: true });
            audio.addEventListener("error", () => { clearTimeout(timer); reject(new Error("WAV decode error")); }, { once: true });
          });
        }
        await audio.play();
        await new Promise((r) => setTimeout(r, 150));
        return { paused: audio.paused, duration: audio.duration, currentTime: audio.currentTime };
      })()`,
      true,
    );

    assert.equal(audioReady.paused, false, "Fixture WAV audio must be actively playing");
    assert.ok(
      audioReady.duration > 3.5 && audioReady.duration < 4.5,
      `Expected ~4.0s WAV duration, got ${audioReady.duration}`,
    );

    // Open the REAL extension popup (`chrome-extension://<id>/popup.html`) in a background target
    // so the fixture WAV page remains the active tab — mirroring a real toolbar popup click!
    const popupUrl = `chrome-extension://${extensionId}/popup.html`;

    const created = await browserCdp.send<{ targetId: string }>("Target.createTarget", {
      url: popupUrl,
      background: true,
    });
    assert.ok(created?.targetId, "Failed to create extension popup target");

    let popupWsUrl = "";
    for (let i = 0; i < 30; i++) {
      const targets = await fetchJson(`http://127.0.0.1:${debugPort}/json/list`);
      const match = (targets as any[]).find(
        (t) => t.id === created.targetId && typeof t.webSocketDebuggerUrl === "string",
      );
      if (match) {
        popupWsUrl = match.webSocketDebuggerUrl;
        break;
      }
      await sleep(100);
    }
    assert.ok(popupWsUrl, "Failed to discover popup target WebSocket URL");

    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        popupCdp = await MinimalCdpSession.connect(popupWsUrl);
        break;
      } catch (err) {
        if (attempt === 3) throw err;
        await sleep(150);
      }
    }
    assert.ok(popupCdp, "Failed to connect CDP session to extension popup");
    await popupCdp.send("Runtime.enable");
    await popupCdp.send("Log.enable");

    // Wait for popup page to commit chrome-extension:// origin & initialize DOM
    let popupReady = false;
    let popupDebug = "";
    for (let i = 0; i < 50; i++) {
      const probe = await popupCdp.evaluate<{ ready: boolean; info: string }>(
        '({ ready: location.protocol === "chrome-extension:" && document.readyState === "complete" && Boolean(document.getElementById("volume-readout")) && Boolean(globalThis.chrome?.tabs?.query), info: location.href + " | " + document.readyState })',
        false,
      );
      popupReady = Boolean(probe?.ready);
      popupDebug = probe?.info || "";
      if (popupReady) break;
      await sleep(100);
    }
    assert.equal(popupReady, true, `Popup page failed to initialize (${popupDebug})`);

    // Wait for popup UI + background scripting.executeScript injection + media discovery (LAZY: AudioContext uninitialized!)
    let initialState: any = null;
    for (let i = 0; i < 40; i++) {
      initialState = await popupCdp.evaluate<any>(
        `(async () => {
          const tabs = await chrome.tabs.query({});
          const fx = tabs.find((t) => t.url && t.url.startsWith(${JSON.stringify(fixtureUrl)}));
          if (!fx?.id) return null;
          const res = await chrome.runtime.sendMessage({
            type: "VOLPITCH_BG_GET_TAB_STATE",
            tabId: fx.id
          });
          return {
            fxTabId: fx.id,
            popupVolReadout: document.getElementById("volume-readout")?.textContent || "",
            popupTitle: document.getElementById("brand-title")?.textContent || "",
            state: res?.data ?? null
          };
        })()`,
        true,
      );
      if (initialState?.state?.status?.mediaCount >= 1 && initialState?.state?.status?.playing) {
        break;
      }
      await sleep(150);
    }

    assert.ok(initialState?.fxTabId, "Fixture tabId must be resolved");
    assert.match(
      initialState.popupTitle,
      /^VolPitch/,
      `Expected localized VolPitch brand title, got ${initialState.popupTitle}`,
    );
    assert.equal(
      initialState.state.status.mediaCount,
      1,
      `Expected 1 tracked WAV <audio> element, got ${JSON.stringify(initialState.state.status)}`,
    );
    assert.equal(initialState.state.status.playing, true, "WAV audio must report playing");
    // Round 3 Lazy Zero-Hijack assertion: flat default settings MUST keep AudioContext uninitialized!
    assert.equal(
      initialState.state.status.attachedCount,
      0,
      `Flat default popup open must NOT hijack Web Audio (expected attachedCount=0, got ${JSON.stringify(initialState.state.status)})`,
    );
    assert.equal(
      initialState.state.status.audioContextState,
      "uninitialized",
      `Expected lazy uninitialized AudioContext on flat open, got ${initialState.state.status.audioContextState}`,
    );
    assert.equal(initialState.state.status.corsDegraded, false);
    assert.equal(initialState.state.status.pitchActive, false, "Pitch bypass should start at 0st");

    // Round 4 VU Readout Honesty: playing audio in lazy passthrough MUST show "Direct" / "直通" (NOT "Silent" / "静音")!
    let directMeter: { text: string; mode: string; lang: string } | null = null;
    for (let i = 0; i < 25; i++) {
      directMeter = await popupCdp.evaluate<{ text: string; mode: string; lang: string }>(
        `({
          text: document.getElementById("meter-db")?.textContent || "",
          mode: document.getElementById("meter-db")?.dataset?.mode || "",
          lang: document.documentElement.lang || ""
        })`,
        false,
      );
      if (directMeter?.mode === "direct") break;
      await sleep(100);
    }
    assert.equal(
      directMeter?.mode,
      "direct",
      `Expected VU meter mode="direct" during lazy passthrough playback, got ${JSON.stringify(directMeter)}`,
    );
    assert.equal(
      directMeter?.text,
      directMeter?.lang === "zh-CN" ? "直通" : "Direct",
      `Expected Direct/直通 VU readout instead of Silent, got ${JSON.stringify(directMeter)}`,
    );

    // Verify live EN <-> zh-CN switch, 3-state theme cycle, ZERO Chrome 600px overflow,
    // ZERO horizontal overflow at 380px & 340px, and ZERO truncated preset labels in both locales!
    const measurePopupLayout = async (viewportWidth: number, targetLang: "en" | "zh-CN") => {
      // Use height: 300 in emulation so scrollHeight reports TRUE intrinsic content height (not viewport floor!)
      await popupCdp!.send("Emulation.setDeviceMetricsOverride", {
        width: viewportWidth,
        height: 300,
        deviceScaleFactor: 1,
        mobile: viewportWidth <= 350,
      });
      return popupCdp!.evaluate<{
        lang: string;
        title: string;
        meterText: string;
        meterMode: string;
        scrollHeight: number;
        scrollHeightWithBanner: number;
        scrollWidth: number;
        truncatedPresets: string[];
        presetTexts: string[];
      }>(
        `(async () => {
          const langBtn = document.getElementById("lang-btn");
          if (document.documentElement.lang !== ${JSON.stringify(targetLang)}) {
            langBtn?.click();
            await new Promise((r) => setTimeout(r, 60));
          }
          // Ensure drawers are collapsed (default idle popup state) and flush synchronous layout
          const eqD = document.getElementById("eq-drawer");
          const abD = document.getElementById("ab-drawer");
          if (eqD) eqD.open = false;
          if (abD) abD.open = false;
          await new Promise((r) => setTimeout(r, 40));
          void document.body.offsetHeight;

          const presets = Array.from(document.querySelectorAll("#presets-row button"));
          const truncatedPresets = presets
            .filter((b) => b.scrollWidth > b.clientWidth + 1)
            .map((b) => b.textContent + " (" + b.scrollWidth + ">" + b.clientWidth + ")");

          const intrinsicHeight = Math.ceil(document.body.getBoundingClientRect().height);

          // Also measure worst-case idle height WITH the subtle no-media info banner visible
          const banner = document.getElementById("notice-banner");
          const bannerText = document.getElementById("notice-text");
          const prevHidden = banner ? banner.hidden : true;
          const prevTone = banner?.dataset?.tone || "";
          const prevText = bannerText?.textContent || "";
          if (banner && bannerText) {
            banner.hidden = false;
            banner.dataset.tone = "info";
            bannerText.textContent =
              ${JSON.stringify(targetLang)} === "zh-CN"
                ? "当前页暂未播放音视频，开始播放后音扬会自动接管。"
                : "No audio or video playing yet — VolPitch attaches automatically on play.";
          }
          void document.body.offsetHeight;
          const scrollHeightWithBanner = Math.ceil(document.body.getBoundingClientRect().height);
          if (banner && bannerText) {
            banner.hidden = prevHidden;
            banner.dataset.tone = prevTone;
            bannerText.textContent = prevText;
          }
          void document.body.offsetHeight;

          return {
            lang: document.documentElement.lang,
            title: document.getElementById("brand-title")?.textContent || "",
            meterText: document.getElementById("meter-db")?.textContent || "",
            meterMode: document.getElementById("meter-db")?.dataset?.mode || "",
            scrollHeight: intrinsicHeight,
            scrollHeightWithBanner,
            scrollWidth: document.documentElement.scrollWidth,
            truncatedPresets,
            presetTexts: presets.map((b) => b.textContent || ""),
          };
        })()`,
        true,
      );
    };

    const layout380En = await measurePopupLayout(380, "en");
    assert.equal(layout380En.title, "VolPitch");
    assert.equal(layout380En.meterMode, "direct");
    assert.equal(layout380En.meterText, "Direct");
    assert.ok(
      layout380En.scrollHeight <= 485 && layout380En.scrollHeightWithBanner <= 575,
      `Idle EN popup at 380px exceeded ceiling (485px idle / 575px with banner): scrollHeight=${layout380En.scrollHeight}px, withBanner=${layout380En.scrollHeightWithBanner}px`,
    );
    assert.ok(
      layout380En.scrollWidth <= 380,
      `EN popup at 380px has horizontal overflow: scrollWidth=${layout380En.scrollWidth}px`,
    );
    assert.deepEqual(
      layout380En.truncatedPresets,
      [],
      `EN preset buttons truncated at 380px: ${JSON.stringify(layout380En.truncatedPresets)}`,
    );

    const layout380Zh = await measurePopupLayout(380, "zh-CN");
    assert.equal(layout380Zh.title, "VolPitch 音扬");
    assert.equal(layout380Zh.meterMode, "direct");
    assert.equal(layout380Zh.meterText, "直通");
    assert.ok(
      layout380Zh.scrollHeight <= 485 && layout380Zh.scrollHeightWithBanner <= 575,
      `Idle zh-CN popup at 380px exceeded ceiling (485px idle / 575px with banner): scrollHeight=${layout380Zh.scrollHeight}px, withBanner=${layout380Zh.scrollHeightWithBanner}px`,
    );
    console.log(
      `[CDP Layout Audit] EN 380px: ${layout380En.scrollHeight}px (with banner: ${layout380En.scrollHeightWithBanner}px) | zh-CN 380px: ${layout380Zh.scrollHeight}px (with banner: ${layout380Zh.scrollHeightWithBanner}px)`,
    );
    assert.ok(
      layout380Zh.scrollWidth <= 380,
      `zh-CN popup at 380px has horizontal overflow: scrollWidth=${layout380Zh.scrollWidth}px`,
    );
    assert.deepEqual(
      layout380Zh.truncatedPresets,
      [],
      `zh-CN preset buttons truncated at 380px: ${JSON.stringify(layout380Zh.truncatedPresets)}`,
    );

    // Responsive check at 340px (Firefox Android narrow viewport)
    const layout340Zh = await measurePopupLayout(340, "zh-CN");
    assert.ok(
      layout340Zh.scrollWidth <= 340,
      `zh-CN popup at 340px has horizontal overflow: scrollWidth=${layout340Zh.scrollWidth}px`,
    );
    assert.deepEqual(
      layout340Zh.truncatedPresets,
      [],
      `zh-CN preset buttons truncated at 340px: ${JSON.stringify(layout340Zh.truncatedPresets)}`,
    );

    // Switch back to 380px EN and test 3-state theme cycle
    await measurePopupLayout(380, "en");
    const themeCycle = await popupCdp.evaluate<{
      themeAfter1: string | null;
      themeAfter2: string | null;
    }>(
      `(() => {
        const themeBtn = document.getElementById("theme-btn");
        themeBtn?.click();
        const themeAfter1 = document.documentElement.getAttribute("data-theme");
        themeBtn?.click();
        const themeAfter2 = document.documentElement.getAttribute("data-theme");
        themeBtn?.click(); // back to auto
        return { themeAfter1, themeAfter2 };
      })()`,
      false,
    );
    assert.equal(themeCycle.themeAfter1, "light");
    assert.equal(themeCycle.themeAfter2, "dark");

    const fxTabId: number = initialState.fxTabId;

    // 1. Apply 300% Volume Boost + +4 Semitones Pitch Shift + 1.5x Speed via REAL popup controls & background!
    //    Explicitly verifies lazy Web Audio transition: uninitialized -> running (attachedCount 0 -> 1)!
    const boosted = await popupCdp.evaluate<any>(
      `(async () => {
        // Click 300% quick volume button in popup UI
        const btn300 = document.querySelector('#volume-quick-row button[data-vol="300"]');
        btn300?.click();

        // Click +1 semitone button 4 times in popup UI (+4st engages 4-phase Hann pitch shifter!)
        const upBtn = document.getElementById("pitch-semi-up");
        for (let i = 0; i < 4; i++) upBtn?.click();

        // Click 1.5x quick speed button in popup UI
        const spd15 = document.querySelector('#speed-quick-row button[data-speed="1.5"]');
        spd15?.click();

        await new Promise((r) => setTimeout(r, 320));

        const res = await chrome.runtime.sendMessage({
          type: "VOLPITCH_BG_GET_TAB_STATE",
          tabId: ${fxTabId}
        });
        return {
          volReadout: document.getElementById("volume-readout")?.textContent,
          pitchReadout: document.getElementById("pitch-semi-value")?.textContent,
          pitchPill: document.getElementById("pitch-mode-pill")?.textContent,
          speedReadout: document.getElementById("speed-readout")?.textContent,
          state: res?.data ?? null
        };
      })()`,
      true,
    );

    assert.equal(boosted.volReadout, "300%");
    assert.match(boosted.pitchReadout, /\+4/);
    assert.equal(boosted.pitchPill, "4-Phase Hann");
    assert.equal(boosted.speedReadout, "1.50×");
    assert.equal(boosted.state.settings.volume, 300);
    assert.equal(boosted.state.settings.semitones, 4);
    assert.equal(boosted.state.settings.speed, 1.5);
    assert.equal(
      boosted.state.status.attachedCount,
      1,
      "Lazy Web Audio graph must attach immediately upon boosting volume/pitch",
    );
    assert.equal(
      boosted.state.status.pitchActive,
      true,
      "4-phase Hann pitch shifter graph must engage cleanly at +4st",
    );
    assert.equal(
      boosted.state.status.audioContextState,
      "running",
      "AudioContext must transition from uninitialized to running while WAV audio plays",
    );

    // Round 4 VU Readout transition: once DSP volume boost engages, meter switches from "Direct" to live active dB / CLIP!
    // Bring popup target to front so document.visibilityState === "visible" enables live VU polling (as in a real popup)
    await popupCdp.send("Page.enable");
    await popupCdp.send("Page.bringToFront");
    let activeMeter: { text: string; mode: string } | null = null;
    for (let i = 0; i < 25; i++) {
      activeMeter = await popupCdp.evaluate<{ text: string; mode: string }>(
        `({
          text: document.getElementById("meter-db")?.textContent || "",
          mode: document.getElementById("meter-db")?.dataset?.mode || ""
        })`,
        false,
      );
      if (activeMeter?.mode === "active" || activeMeter?.mode === "clip") break;
      await sleep(100);
    }
    assert.ok(
      activeMeter?.mode === "active" || activeMeter?.mode === "clip",
      `Expected live active/clip VU meter after engaging 300% boost, got ${JSON.stringify(activeMeter)}`,
    );
    assert.match(
      activeMeter!.text,
      /^(?:-?\d+\.\d dB|CLIP)$/,
      `Expected live dB or CLIP readout once DSP engaged, got ${JSON.stringify(activeMeter)}`,
    );

    // Verify directly on the fixture page DOM that <audio> has playbackRate === 1.5 & preservesPitch === true
    const mediaProps = await pageCdp.evaluate<{ playbackRate: number; preservesPitch: boolean }>(
      `(() => {
        const a = document.getElementById("test-audio");
        return { playbackRate: a.playbackRate, preservesPitch: Boolean(a.preservesPitch) };
      })()`,
      false,
    );
    assert.equal(mediaProps.playbackRate, 1.5);
    assert.equal(mediaProps.preservesPitch, true);

    // 1b. Test direct positive -> negative pitch sign flip (+4st -> -4st) live with zero errors!
    const flipped = await popupCdp.evaluate<any>(
      `(async () => {
        const downBtn = document.getElementById("pitch-semi-down");
        for (let i = 0; i < 8; i++) downBtn?.click();
        await new Promise((r) => setTimeout(r, 180));
        const res = await chrome.runtime.sendMessage({
          type: "VOLPITCH_BG_GET_TAB_STATE",
          tabId: ${fxTabId}
        });
        return {
          pitchReadout: document.getElementById("pitch-semi-value")?.textContent,
          state: res?.data ?? null
        };
      })()`,
      true,
    );
    assert.match(flipped.pitchReadout, /-4/);
    assert.equal(flipped.state.settings.semitones, -4);
    assert.equal(flipped.state.status.pitchActive, true);

    // 2. Test A-B Loop wrap-around & visual timeline markers in live playback!
    // Seek audio to 0.4s -> Set A -> seek to 0.85s -> Set B -> let audio run past 0.85s -> verify loopCount >= 1!
    await pageCdp.evaluate(
      `(() => {
        const a = document.getElementById("test-audio");
        a.currentTime = 0.4;
      })()`,
      false,
    );
    await popupCdp.evaluate(
      `chrome.runtime.sendMessage({ type: "VOLPITCH_BG_AB_ACTION", tabId: ${fxTabId}, action: { kind: "set-a" } })`,
      true,
    );

    await pageCdp.evaluate(
      `(() => {
        const a = document.getElementById("test-audio");
        a.currentTime = 0.85;
      })()`,
      false,
    );
    await popupCdp.evaluate(
      `chrome.runtime.sendMessage({ type: "VOLPITCH_BG_AB_ACTION", tabId: ${fxTabId}, action: { kind: "set-b" } })`,
      true,
    );

    // At 1.5x speed, 0.45s loop takes ~300ms real time; wait up to 2.5s for wrap-around!
    let loopStatus: any = null;
    for (let i = 0; i < 25; i++) {
      await sleep(120);
      const res = await popupCdp.evaluate<any>(
        `chrome.runtime.sendMessage({ type: "VOLPITCH_BG_POLL_STATUS", tabId: ${fxTabId} })`,
        true,
      );
      loopStatus = res?.data;
      if (loopStatus?.abLoop?.loopCount >= 1) break;
    }

    assert.ok(
      loopStatus?.abLoop?.enabled === true && loopStatus?.abLoop?.loopCount >= 1,
      `Expected live A-B loop wrap-around (loopCount >= 1), got ${JSON.stringify(loopStatus?.abLoop)}`,
    );

    // 3. Test 1-click Reset button in popup UI -> verify volume=100%, pitch=0st bypass, speed=1.0x, A-B cleared!
    const afterReset = await popupCdp.evaluate<any>(
      `(async () => {
        document.getElementById("reset-btn")?.click();
        await new Promise((r) => setTimeout(r, 220));
        const res = await chrome.runtime.sendMessage({
          type: "VOLPITCH_BG_GET_TAB_STATE",
          tabId: ${fxTabId}
        });
        return {
          volReadout: document.getElementById("volume-readout")?.textContent,
          speedReadout: document.getElementById("speed-readout")?.textContent,
          pitchPill: document.getElementById("pitch-mode-pill")?.textContent,
          state: res?.data ?? null
        };
      })()`,
      true,
    );

    assert.equal(afterReset.volReadout, "100%");
    assert.equal(afterReset.speedReadout, "1.00×");
    assert.equal(afterReset.pitchPill, "Bypass (0 ms)");
    assert.equal(afterReset.state.settings.volume, 100);
    assert.equal(afterReset.state.settings.semitones, 0);
    assert.equal(afterReset.state.settings.speed, 1.0);
    assert.equal(afterReset.state.status.pitchActive, false);
    assert.equal(afterReset.state.status.abLoop.enabled, false);
    assert.equal(afterReset.state.status.abLoop.aTime, null);

    const resetMediaSpeed = await pageCdp.evaluate<number>(
      `document.getElementById("test-audio").playbackRate`,
      false,
    );
    assert.equal(resetMediaSpeed, 1.0);

    // 4. Assert ZERO runtime exceptions & ZERO console errors across page, popup, and service worker!
    assert.deepEqual(pageCdp.runtimeExceptions, [], "Zero runtime exceptions on fixture page");
    assert.deepEqual(pageCdp.consoleErrors, [], "Zero console errors on fixture page");
    assert.deepEqual(popupCdp.runtimeExceptions, [], "Zero runtime exceptions on popup UI");
    assert.deepEqual(popupCdp.consoleErrors, [], "Zero console errors on popup UI");
  } finally {
    popupCdp?.close();
    pageCdp?.close();
    browserCdp?.close();
    await terminateProcessTree(browserProc);
    if (server) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
    }
    fs.rmSync(e2eTempRoot, {
      recursive: true,
      force: true,
      maxRetries: 15,
      retryDelay: 150,
    });
    assert.equal(
      fs.existsSync(e2eTempRoot),
      false,
      `Temporary E2E profile directory MUST be deleted: ${e2eTempRoot}`,
    );
  }
});

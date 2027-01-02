import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import zlib from "node:zlib";

const root = process.cwd();
const extDir = path.join(root, "extension");
const distFirefox = path.join(root, "dist-firefox");
const distChromium = path.join(root, "dist-chromium");
const distExt = path.join(root, "dist-extension");

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC_TABLE[n] = c >>> 0;
}

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function readZipVerified(archivePath: string): Map<string, Buffer> {
  const buf = fs.readFileSync(archivePath);
  // Locate EOCD signature 0x06054b50 from end
  let eocdOffset = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65558); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  assert.ok(eocdOffset >= 0, `Missing PKZIP EOCD in ${archivePath}`);

  const totalEntries = buf.readUInt16LE(eocdOffset + 10);
  const centralOffset = buf.readUInt32LE(eocdOffset + 16);
  const entries = new Map<string, Buffer>();

  let pos = centralOffset;
  for (let i = 0; i < totalEntries; i++) {
    assert.equal(buf.readUInt32LE(pos), 0x02014b50, "Invalid central directory header");
    const method = buf.readUInt16LE(pos + 10);
    const expectedCrc = buf.readUInt32LE(pos + 16);
    const compSize = buf.readUInt32LE(pos + 20);
    const uncompSize = buf.readUInt32LE(pos + 24);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const localHeaderOffset = buf.readUInt32LE(pos + 42);
    const name = buf.subarray(pos + 46, pos + 46 + nameLen).toString("utf8");

    assert.equal(buf.readUInt32LE(localHeaderOffset), 0x04034b50, "Invalid local file header");
    const localNameLen = buf.readUInt16LE(localHeaderOffset + 26);
    const localExtraLen = buf.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const rawSlice = buf.subarray(dataStart, dataStart + compSize);

    const data = method === 0 ? Buffer.from(rawSlice) : zlib.inflateRawSync(rawSlice);
    assert.equal(data.length, uncompSize, `Uncompressed size mismatch for ${name}`);
    assert.equal(crc32(data), expectedCrc, `CRC32 mismatch for ${name}`);
    entries.set(name, data);

    pos += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

function listFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listFiles(full));
    else out.push(full);
  }
  return out;
}

test("Firefox MV3 manifest meets Mozilla AMO 2026 Desktop + Android requirements", () => {
  const manifestPath = path.join(distFirefox, "manifest.json");
  assert.ok(fs.existsSync(manifestPath), "dist-firefox/manifest.json must exist");
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));

  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.browser_specific_settings?.gecko?.id, "volpitch@isot.si");
  assert.equal(manifest.browser_specific_settings?.gecko?.strict_min_version, "140.0");
  assert.equal(manifest.browser_specific_settings?.gecko_android?.strict_min_version, "142.0");
  assert.deepEqual(
    manifest.browser_specific_settings?.gecko?.data_collection_permissions?.required,
    ["none"],
  );
  assert.deepEqual(manifest.background, {
    scripts: ["background.js"],
    type: "module",
  });
  assert.deepEqual(manifest.permissions, ["storage", "tabs", "activeTab", "scripting"]);
  assert.deepEqual(manifest.host_permissions, ["http://*/*", "https://*/*"]);
  assert.equal(Object.keys(manifest.commands || {}).length, 4);
  assert.equal(
    manifest.content_security_policy?.extension_pages,
    "script-src 'self'; object-src 'self'; connect-src 'self' data: blob:",
  );
});

test("Chromium MV3 manifest meets Chrome Web Store requirements without Firefox keys", () => {
  const manifestPath = path.join(distChromium, "manifest.json");
  assert.ok(fs.existsSync(manifestPath), "dist-chromium/manifest.json must exist");
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));

  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.minimum_chrome_version, "120");
  assert.deepEqual(manifest.background, {
    service_worker: "background.js",
    type: "module",
  });
  assert.equal(manifest.browser_specific_settings, undefined);
  assert.deepEqual(manifest.permissions, ["storage", "tabs", "scripting"]);
  assert.equal(manifest.permissions.includes("activeTab"), false);
  assert.deepEqual(manifest.host_permissions, ["http://*/*", "https://*/*"]);
  assert.equal(Object.keys(manifest.commands || {}).length, 4);
  assert.equal(
    manifest.content_security_policy?.extension_pages,
    "script-src 'self'; object-src 'self'; connect-src 'self' data: blob:",
  );
});

test("Locale message files exist in EN and zh_CN with <= 45 char name and <= 132 char description", () => {
  for (const locale of ["en", "zh_CN"]) {
    const p = path.join(extDir, "_locales", locale, "messages.json");
    assert.ok(fs.existsSync(p), `Missing locale file: ${p}`);
    const messages = JSON.parse(fs.readFileSync(p, "utf8"));
    const nameLen = messages.extensionName?.message?.length ?? 0;
    const descLen = messages.extensionDescription?.message?.length ?? 0;
    assert.ok(nameLen > 0 && nameLen <= 45, `${locale} extensionName length=${nameLen} exceeds 45`);
    assert.ok(
      descLen > 0 && descLen <= 132,
      `${locale} extensionDescription length=${descLen} exceeds 132`,
    );
  }
});

test("All PNG icons have valid magic bytes and exact 16/32/48/128 IHDR pixel dimensions", () => {
  for (const dir of [extDir, distFirefox, distChromium]) {
    for (const size of [16, 32, 48, 128]) {
      const iconPath = path.join(dir, "icons", `icon-${size}.png`);
      assert.ok(fs.existsSync(iconPath), `Missing icon ${iconPath}`);
      const buf = fs.readFileSync(iconPath);
      assert.ok(buf.subarray(0, 8).equals(PNG_MAGIC), `Invalid PNG signature in ${iconPath}`);
      assert.equal(buf.subarray(12, 16).toString("ascii"), "IHDR");
      assert.equal(buf.readUInt32BE(16), size, `Width mismatch on ${iconPath}`);
      assert.equal(buf.readUInt32BE(20), size, `Height mismatch on ${iconPath}`);
    }
  }
});

test("Zero eval, new Function, innerHTML, AudioWorklet, inline scripts, or remote URLs in src/extension/dist", () => {
  const forbiddenCodeRules = [
    { re: /\beval\s*\(/, name: "eval()" },
    { re: /\bnew\s+Function\s*\(/, name: "new Function()" },
    { re: /\bsetTimeout\s*\(\s*["'`]/, name: "string setTimeout" },
    { re: /\bsetInterval\s*\(\s*["'`]/, name: "string setInterval" },
    { re: /\.innerHTML\s*=/, name: ".innerHTML =" },
    { re: /\.outerHTML\s*=/, name: ".outerHTML =" },
    { re: /\binsertAdjacentHTML\s*\(/, name: "insertAdjacentHTML(" },
    { re: /\bdocument\.write\s*\(/, name: "document.write(" },
    { re: /\.audioWorklet\.addModule\s*\(/, name: "audioWorklet.addModule()" },
  ];

  for (const dir of [path.join(root, "src"), extDir, distFirefox, distChromium]) {
    for (const file of listFiles(dir)) {
      if (file.endsWith(".ts") || file.endsWith(".js")) {
        const text = fs.readFileSync(file, "utf8");
        for (const rule of forbiddenCodeRules) {
          assert.equal(
            rule.re.test(text),
            false,
            `Forbidden ${rule.name} found in ${path.relative(root, file)}`,
          );
        }
      } else if (file.endsWith(".html")) {
        const html = fs.readFileSync(file, "utf8");
        const scripts = html.match(/<script\b[^>]*>/gi) ?? [];
        for (const tag of scripts) {
          assert.match(tag, /\bsrc\s*=\s*["'][^"']+["']/i, `Inline script in ${file}: ${tag}`);
        }
        assert.equal(/\son[a-z]+\s*=/i.test(html), false, `Inline handler in ${file}`);
        assert.equal(/https?:\/\//i.test(html), false, `External URL in ${file}`);
        assert.match(html, /<meta\s+name=["']color-scheme["']\s+content=["']light dark["']\s*>/i);
      } else if (file.endsWith(".css")) {
        const css = fs.readFileSync(file, "utf8");
        assert.equal(/https?:\/\//i.test(css), false, `External URL in ${file}`);
      }
    }
  }
});

test("Zero direct AudioParam .value = mutations in Web Audio DSP source files", () => {
  const dspFiles = [
    path.join(root, "src", "audio", "pitch-shifter.ts"),
    path.join(root, "src", "content", "audio-controller.ts"),
  ];
  const directParamAssignRe =
    /\.(?:gain|delayTime|playbackRate|frequency|Q|threshold|knee|ratio|attack|release)\.value\s*=/;

  for (const file of dspFiles) {
    const src = fs.readFileSync(file, "utf8");
    assert.equal(
      directParamAssignRe.test(src),
      false,
      `Found abrupt direct AudioParam .value = assignment in ${path.relative(root, file)}; use initAudioParam/smoothAudioParam instead`,
    );
  }
});

test("Packaged .xpi, -source.zip, and chromium .zip archives exist and verify CRC32 integrity", () => {
  const xpiPath = path.join(distExt, "volpitch-firefox-0.1.0.xpi");
  const srcZipPath = path.join(distExt, "volpitch-firefox-0.1.0-source.zip");
  const crZipPath = path.join(distExt, "volpitch-chromium-0.1.0.zip");

  for (const archivePath of [xpiPath, srcZipPath, crZipPath]) {
    assert.ok(fs.existsSync(archivePath), `Missing package: ${archivePath}`);
    const stat = fs.statSync(archivePath);
    assert.ok(stat.size > 4096, `Unexpectedly small archive (${stat.size}B): ${archivePath}`);
  }

  const xpiEntries = readZipVerified(xpiPath);
  assert.ok(xpiEntries.has("manifest.json"));
  assert.ok(xpiEntries.has("background.js"));
  assert.ok(xpiEntries.has("audio-controller.js"));
  assert.ok(xpiEntries.has("popup.html"));
  assert.ok(xpiEntries.has("popup.js"));
  assert.ok(xpiEntries.has("styles/ui.css"));

  // Unminified readable JS for AMO reviewers
  const controllerJs = xpiEntries.get("audio-controller.js")!.toString("utf8");
  assert.ok(
    controllerJs.split("\n").length > 150,
    "Firefox audio-controller.js must be readable unminified JS",
  );

  const crEntries = readZipVerified(crZipPath);
  assert.ok(crEntries.has("manifest.json"));
  assert.ok(crEntries.has("audio-controller.js"));
  assert.ok(crEntries.has("popup.js"));

  const srcEntries = readZipVerified(srcZipPath);
  assert.ok(srcEntries.has("package.json"));
  assert.ok(srcEntries.has("tsconfig.json"));
  assert.ok(srcEntries.has("BUILD.md"));
  assert.ok(srcEntries.has("README.md"));
  assert.ok(srcEntries.has("CHROMEWEBSTORE.md"));
  assert.ok(srcEntries.has("scripts/build-extension.mjs"));
  assert.ok(srcEntries.has("src/audio/pitch-shifter.ts"));
  for (const key of srcEntries.keys()) {
    assert.ok(!key.startsWith("node_modules/"), "node_modules must be excluded from -source.zip");
    assert.ok(!key.startsWith("dist-firefox/"), "dist-firefox must be excluded from -source.zip");
    assert.ok(!key.startsWith(".git/"), ".git must be excluded from -source.zip");
  }
});

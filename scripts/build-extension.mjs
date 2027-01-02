#!/usr/bin/env node
/**
 * VolPitch Dual-Target MV3 Build & Mozilla AMO 2026 Static Compliance Gate (`scripts/build-extension.mjs`).
 *
 * Outputs:
 *  - dist-firefox/   (Firefox 140.0+ Desktop & Android 142.0+ MV3 Event Page + gecko data_collection_permissions)
 *  - dist-chromium/  (Chrome/Edge 120+ MV3 Service Worker)
 *  - dist-extension/volpitch-firefox-<ver>.xpi
 *  - dist-extension/volpitch-firefox-<ver>-source.zip
 *  - dist-extension/volpitch-chromium-<ver>.zip
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";
import * as esbuild from "esbuild";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");
const extSrcDir = path.join(root, "extension");
const distFirefoxDir = path.join(root, "dist-firefox");
const distChromiumDir = path.join(root, "dist-chromium");
const distExtDir = path.join(root, "dist-extension");

// ============================================================================
// 1. Ensure Real PNG Icons Exist
// ============================================================================
const requiredIconSizes = [16, 32, 48, 128];
const missingIcon = requiredIconSizes.some(
  (sz) => !fs.existsSync(path.join(extSrcDir, "icons", `icon-${sz}.png`)),
);
if (missingIcon) {
  execFileSync(process.execPath, [path.join(__dirname, "generate-icons.mjs")], {
    stdio: "inherit",
  });
}

// ============================================================================
// 2. Clean & Prepare Output Directories
// ============================================================================
for (const dir of [distFirefoxDir, distChromiumDir]) {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
}
fs.mkdirSync(distExtDir, { recursive: true });

function copyDirRecursive(srcDir, dstDir, skipFiles = new Set()) {
  fs.mkdirSync(dstDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    if (skipFiles.has(entry.name)) continue;
    const srcPath = path.join(srcDir, entry.name);
    const dstPath = path.join(dstDir, entry.name);
    if (entry.isDirectory()) {
      copyDirRecursive(srcPath, dstPath, skipFiles);
    } else {
      fs.copyFileSync(srcPath, dstPath);
    }
  }
}

const staticSkip = new Set(["manifest.base.json"]);
copyDirRecursive(extSrcDir, distFirefoxDir, staticSkip);
copyDirRecursive(extSrcDir, distChromiumDir, staticSkip);

// ============================================================================
// 3. Generate Dual-Target Manifest V3 Files from manifest.base.json
// ============================================================================
const baseManifest = JSON.parse(
  fs.readFileSync(path.join(extSrcDir, "manifest.base.json"), "utf8"),
);
const version = baseManifest.version;

const firefoxManifest = {
  ...structuredClone(baseManifest),
  browser_specific_settings: {
    gecko: {
      id: "volpitch@isot.si",
      strict_min_version: "140.0",
      data_collection_permissions: {
        required: ["none"],
      },
    },
    gecko_android: {
      strict_min_version: "142.0",
    },
  },
  background: {
    scripts: ["background.js"],
    type: "module",
  },
};

const chromiumExcludedPerms = new Set(["activeTab"]);
const chromiumManifest = {
  ...structuredClone(baseManifest),
  minimum_chrome_version: "120",
  permissions: baseManifest.permissions.filter((p) => !chromiumExcludedPerms.has(p)),
  background: {
    service_worker: "background.js",
    type: "module",
  },
};
delete chromiumManifest.browser_specific_settings;

fs.writeFileSync(
  path.join(distFirefoxDir, "manifest.json"),
  JSON.stringify(firefoxManifest, null, 2) + "\n",
);
fs.writeFileSync(
  path.join(distChromiumDir, "manifest.json"),
  JSON.stringify(chromiumManifest, null, 2) + "\n",
);

// ============================================================================
// 4. Bundle Readable Unminified Extension Scripts (`minify: false` for AMO!)
// ============================================================================
const esmEntries = [
  { in: "src/background/background.ts", out: "background.js" },
  { in: "src/ui/popup.ts", out: "popup.js" },
];

for (const targetDir of [distFirefoxDir, distChromiumDir]) {
  for (const item of esmEntries) {
    await esbuild.build({
      entryPoints: [path.join(root, item.in)],
      outfile: path.join(targetDir, item.out),
      bundle: true,
      format: "esm",
      target: "es2022",
      minify: false,
      keepNames: true,
      legalComments: "none",
      charset: "utf8",
    });
  }

  // Content controller MUST be self-contained IIFE so `scripting.executeScript` works cleanly
  await esbuild.build({
    entryPoints: [path.join(root, "src/content/audio-controller.ts")],
    outfile: path.join(targetDir, "audio-controller.js"),
    bundle: true,
    format: "iife",
    target: "es2022",
    minify: false,
    keepNames: true,
    legalComments: "none",
    charset: "utf8",
  });
}

// ============================================================================
// 5. Strict Mozilla AMO 2026 & Chrome MV3 Static Compliance Gate
// ============================================================================
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function verifyPngFile(filePath, expectedSize, errors) {
  if (!fs.existsSync(filePath)) {
    errors.push(`Missing PNG icon: ${filePath}`);
    return;
  }
  const buf = fs.readFileSync(filePath);
  if (buf.length < 24 || !buf.subarray(0, 8).equals(PNG_MAGIC)) {
    errors.push(`Invalid PNG magic header: ${filePath}`);
    return;
  }
  const chunkType = buf.subarray(12, 16).toString("ascii");
  if (chunkType !== "IHDR") {
    errors.push(`Missing IHDR chunk in PNG: ${filePath}`);
    return;
  }
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  if (width !== expectedSize || height !== expectedSize) {
    errors.push(
      `PNG dimension mismatch in ${filePath}: expected ${expectedSize}x${expectedSize}, got ${width}x${height}`,
    );
  }
}

function listFilesRecursive(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...listFilesRecursive(full));
    } else {
      out.push(full);
    }
  }
  return out.sort();
}

const forbiddenJsPatterns = [
  { re: /\beval\s*\(/, label: "eval()" },
  { re: /\bnew\s+Function\s*\(/, label: "new Function()" },
  { re: /\bsetTimeout\s*\(\s*["'`]/, label: 'string setTimeout("...")' },
  { re: /\bsetInterval\s*\(\s*["'`]/, label: 'string setInterval("...")' },
  { re: /\.innerHTML\s*=/, label: ".innerHTML assignment" },
  { re: /\.outerHTML\s*=/, label: ".outerHTML assignment" },
  { re: /\binsertAdjacentHTML\s*\(/, label: "insertAdjacentHTML()" },
  { re: /\bdocument\.write\s*\(/, label: "document.write()" },
  {
    re: /\bon(?:click|change|input|load|error|submit|keydown|keyup|mousedown|mouseup)\s*=\s*["']/,
    label: "inline HTML event attribute in template",
  },
  {
    re: /https?:\/\/(?:cdn\.|unpkg\.com|cdn\.jsdelivr\.net|cdnjs\.cloudflare\.com|fonts\.googleapis\.com|fonts\.gstatic\.com|esm\.sh)/i,
    label: "external CDN URL",
  },
];

const disallowedPerms = new Set(["downloads", "cookies", "history", "tabCapture"]);

function auditTargetBuild(targetDir, flavor) {
  const errors = [];
  const manifest = JSON.parse(fs.readFileSync(path.join(targetDir, "manifest.json"), "utf8"));

  if (manifest.manifest_version !== 3) {
    errors.push(`[${flavor}] manifest_version must be 3`);
  }
  const csp = manifest.content_security_policy?.extension_pages || "";
  if (csp !== "script-src 'self'; object-src 'self'; connect-src 'self' data: blob:") {
    errors.push(`[${flavor}] Unexpected CSP: ${csp}`);
  }
  for (const perm of manifest.permissions || []) {
    if (disallowedPerms.has(perm)) {
      errors.push(`[${flavor}] Disallowed permission present: ${perm}`);
    }
  }
  const commandKeys = Object.keys(manifest.commands || {});
  if (commandKeys.length > 4) {
    errors.push(`[${flavor}] Chrome allows at most 4 suggested command keys, found ${commandKeys.length}`);
  }

  if (flavor === "firefox") {
    const gecko = manifest.browser_specific_settings?.gecko;
    const geckoAndroid = manifest.browser_specific_settings?.gecko_android;
    if (gecko?.id !== "volpitch@isot.si") errors.push("[firefox] gecko.id must be volpitch@isot.si");
    if (gecko?.strict_min_version !== "140.0") {
      errors.push("[firefox] gecko.strict_min_version must be 140.0");
    }
    if (geckoAndroid?.strict_min_version !== "142.0") {
      errors.push("[firefox] gecko_android.strict_min_version must be 142.0");
    }
    const reqPerms = gecko?.data_collection_permissions?.required;
    if (!Array.isArray(reqPerms) || reqPerms.length !== 1 || reqPerms[0] !== "none") {
      errors.push('[firefox] gecko.data_collection_permissions.required must be ["none"]');
    }
    if (!Array.isArray(manifest.background?.scripts) || manifest.background.scripts.length === 0) {
      errors.push("[firefox] background.scripts is required");
    }
  } else {
    if (manifest.minimum_chrome_version !== "120") {
      errors.push("[chromium] minimum_chrome_version must be 120");
    }
    if (manifest.background?.service_worker !== "background.js") {
      errors.push("[chromium] background.service_worker must be background.js");
    }
    if (manifest.browser_specific_settings) {
      errors.push("[chromium] Firefox keys must be stripped");
    }
    if (manifest.permissions?.includes("activeTab")) {
      errors.push("[chromium] activeTab permission must be stripped (redundant with host_permissions)");
    }
  }

  for (const sz of requiredIconSizes) {
    verifyPngFile(path.join(targetDir, "icons", `icon-${sz}.png`), sz, errors);
  }

  for (const locale of ["en", "zh_CN"]) {
    const msgPath = path.join(targetDir, "_locales", locale, "messages.json");
    if (!fs.existsSync(msgPath)) {
      errors.push(`[${flavor}] Missing locale file ${msgPath}`);
      continue;
    }
    const msgs = JSON.parse(fs.readFileSync(msgPath, "utf8"));
    const nameLen = msgs.extensionName?.message?.length ?? 0;
    const descLen = msgs.extensionDescription?.message?.length ?? 0;
    if (nameLen === 0 || nameLen > 45) {
      errors.push(`[${flavor}] ${locale} extensionName length ${nameLen} must be 1..45`);
    }
    if (descLen === 0 || descLen > 132) {
      errors.push(`[${flavor}] ${locale} extensionDescription length ${descLen} must be 1..132`);
    }
  }

  for (const file of listFilesRecursive(targetDir)) {
    const rel = path.relative(targetDir, file).replace(/\\/g, "/");
    if (file.endsWith(".js")) {
      const content = fs.readFileSync(file, "utf8");
      for (const rule of forbiddenJsPatterns) {
        if (rule.re.test(content)) {
          errors.push(`[${flavor}] Forbidden ${rule.label} detected in ${rel}`);
        }
      }
    } else if (file.endsWith(".html")) {
      const html = fs.readFileSync(file, "utf8");
      const scriptTags = html.match(/<script\b[^>]*>/gi) || [];
      for (const tag of scriptTags) {
        if (!/\bsrc\s*=\s*["'][^"']+["']/i.test(tag)) {
          errors.push(`[${flavor}] Inline <script> tag forbidden in ${rel}: ${tag}`);
        }
      }
      if (/\son[a-z]+\s*=/i.test(html)) {
        errors.push(`[${flavor}] Inline HTML event handler forbidden in ${rel}`);
      }
      if (/https?:\/\//i.test(html)) {
        errors.push(`[${flavor}] External http(s) URL forbidden in ${rel}`);
      }
    } else if (file.endsWith(".css")) {
      const css = fs.readFileSync(file, "utf8");
      if (/https?:\/\//i.test(css)) {
        errors.push(`[${flavor}] External http(s) URL forbidden in ${rel}`);
      }
    }
  }

  return errors;
}

const complianceErrors = [
  ...auditTargetBuild(distFirefoxDir, "firefox"),
  ...auditTargetBuild(distChromiumDir, "chromium"),
];

if (complianceErrors.length > 0) {
  console.error("AMO 2026 / MV3 Static Compliance Gate FAILED:\n - " + complianceErrors.join("\n - "));
  process.exit(1);
}

// ============================================================================
// 6. Pure-Node Deterministic PKZIP Packager (Zero Python / External CLI Needed)
// ============================================================================
const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC_TABLE[n] = c >>> 0;
}

function crc32Buf(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function writeZipArchive(filesToPack, destPath) {
  if (filesToPack.length > 65535) {
    throw new Error("ZIP archive exceeds 65535-entry PKZIP limit");
  }
  const localChunks = [];
  const centralChunks = [];
  let localOffset = 0;

  for (const item of filesToPack) {
    const nameBuf = Buffer.from(item.relPath, "utf8");
    const rawBuf = fs.readFileSync(item.fullPath);
    const crc = crc32Buf(rawBuf);
    const isBinaryImg = /\.(?:png|webp|jpg|jpeg|gif|xpi|zip)$/i.test(item.relPath);

    let method = 0;
    let payload = rawBuf;
    if (!isBinaryImg && rawBuf.length >= 48) {
      const deflated = zlib.deflateRawSync(rawBuf, { level: 9 });
      if (deflated.length < rawBuf.length) {
        method = 8;
        payload = deflated;
      }
    }

    const dosTime = 0;
    const dosDate = ((2026 - 1980) << 9) | (1 << 5) | 1;

    const localHdr = Buffer.alloc(30);
    localHdr.writeUInt32LE(0x04034b50, 0);
    localHdr.writeUInt16LE(20, 4);
    localHdr.writeUInt16LE(0x0800, 6);
    localHdr.writeUInt16LE(method, 8);
    localHdr.writeUInt16LE(dosTime, 10);
    localHdr.writeUInt16LE(dosDate, 12);
    localHdr.writeUInt32LE(crc, 14);
    localHdr.writeUInt32LE(payload.length, 18);
    localHdr.writeUInt32LE(rawBuf.length, 22);
    localHdr.writeUInt16LE(nameBuf.length, 26);
    localHdr.writeUInt16LE(0, 28);

    localChunks.push(localHdr, nameBuf, payload);

    const centralHdr = Buffer.alloc(46);
    centralHdr.writeUInt32LE(0x02014b50, 0);
    centralHdr.writeUInt16LE(20, 4);
    centralHdr.writeUInt16LE(20, 6);
    centralHdr.writeUInt16LE(0x0800, 8);
    centralHdr.writeUInt16LE(method, 10);
    centralHdr.writeUInt16LE(dosTime, 12);
    centralHdr.writeUInt16LE(dosDate, 14);
    centralHdr.writeUInt32LE(crc, 16);
    centralHdr.writeUInt32LE(payload.length, 20);
    centralHdr.writeUInt32LE(rawBuf.length, 24);
    centralHdr.writeUInt16LE(nameBuf.length, 28);
    centralHdr.writeUInt16LE(0, 30);
    centralHdr.writeUInt16LE(0, 32);
    centralHdr.writeUInt16LE(0, 34);
    centralHdr.writeUInt16LE(0, 36);
    centralHdr.writeUInt32LE(0, 38);
    centralHdr.writeUInt32LE(localOffset, 42);

    centralChunks.push(centralHdr, nameBuf);
    localOffset += 30 + nameBuf.length + payload.length;
  }

  const centralBuf = Buffer.concat(centralChunks);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(filesToPack.length, 8);
  eocd.writeUInt16LE(filesToPack.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(localOffset, 16);
  eocd.writeUInt16LE(0, 20);

  fs.rmSync(destPath, { force: true });
  fs.writeFileSync(destPath, Buffer.concat([...localChunks, centralBuf, eocd]));
}

function collectDirEntries(baseDir, excludedTopDirs = new Set()) {
  const entries = [];
  function walk(curr) {
    const items = fs.readdirSync(curr, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name),
    );
    for (const item of items) {
      const full = path.join(curr, item.name);
      const rel = path.relative(baseDir, full).replace(/\\/g, "/");
      const topSeg = rel.split("/")[0];
      if (excludedTopDirs.has(topSeg) || excludedTopDirs.has(item.name)) continue;
      if (item.isDirectory()) {
        walk(full);
      } else {
        entries.push({ fullPath: full, relPath: rel });
      }
    }
  }
  walk(baseDir);
  return entries;
}

const firefoxXpiPath = path.join(distExtDir, `volpitch-firefox-${version}.xpi`);
const firefoxSourceZipPath = path.join(distExtDir, `volpitch-firefox-${version}-source.zip`);
const chromiumZipPath = path.join(distExtDir, `volpitch-chromium-${version}.zip`);

writeZipArchive(collectDirEntries(distFirefoxDir), firefoxXpiPath);
writeZipArchive(collectDirEntries(distChromiumDir), chromiumZipPath);
writeZipArchive(
  collectDirEntries(
    root,
    new Set([
      ".git",
      "node_modules",
      "dist",
      "dist-tests",
      "dist-firefox",
      "dist-chromium",
      "dist-extension",
      ".DS_Store",
      "Thumbs.db",
    ]),
  ),
  firefoxSourceZipPath,
);

console.log(
  `AMO 2026 & Chrome MV3 Compliance Gate PASSED (gecko.id=volpitch@isot.si, min_ff=140.0, min_android=142.0, min_cr=120, zero-eval/innerHTML=OK)`,
);
for (const pkgPath of [firefoxXpiPath, firefoxSourceZipPath, chromiumZipPath]) {
  const size = fs.statSync(pkgPath).size;
  console.log(`  Package: ${pkgPath} (${size} bytes)`);
}

import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";
import { build } from "esbuild";
import ts from "typescript";

const here = dirname(fileURLToPath(import.meta.url));
const desktopDir = resolve(here, "..");
const repoRoot = resolve(desktopDir, "../..");
const distDir = join(desktopDir, "dist");

// 1. Transpile classic CommonJS preload for Electron's sandboxed renderer.
const preloadSource = await readFile(join(desktopDir, "src/preload.ts"), "utf8");
const preload = ts.transpileModule(preloadSource, {
  compilerOptions: {
    target: ts.ScriptTarget.ES2023,
    module: ts.ModuleKind.CommonJS,
    moduleDetection: ts.ModuleDetectionKind.Legacy,
  },
});
await mkdir(join(distDir, "setup"), { recursive: true });
await writeFile(join(distDir, "preload.cjs"), preload.outputText);

// 2. Copy local setup HTML/CSS assets.
for (const name of ["index.html", "style.css"]) {
  await cp(join(desktopDir, "src/setup", name), join(distDir, "setup", name));
}

// 3. Bundle desktop main process (inlines @hoa/contracts so packaged Electron needs no pnpm symlinks).
await build({
  entryPoints: [join(desktopDir, "src/main.ts")],
  outfile: join(distDir, "main.bundle.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  external: ["electron"],
  sourcemap: false,
  banner: {
    js: 'import { createRequire as __hoaCreateRequire } from "node:module"; const require = __hoaCreateRequire(import.meta.url);',
  },
});

// 4. Bundle self-contained WSL2/Linux backend server (runs on clean Node 24 with zero external node_modules).
// node-pty is kept optional/external; TerminalManager falls back seamlessly to Python3 PTY when absent.
const serverEntry = join(repoRoot, "apps/server/src/bin.ts");
if (existsSync(serverEntry)) {
  const bundleDir = join(distDir, "server-bundle");
  await rm(bundleDir, { recursive: true, force: true });
  await mkdir(bundleDir, { recursive: true });
  await build({
    entryPoints: [serverEntry],
    outfile: join(bundleDir, "bin.js"),
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node24",
    external: ["node-pty", "node:sqlite"],
    sourcemap: false,
    banner: {
      js: 'import { createRequire as __hoaCreateRequire } from "node:module"; const require = __hoaCreateRequire(import.meta.url);',
    },
  });
  await writeFile(
    join(bundleDir, "package.json"),
    JSON.stringify({ name: "hoa-server-bundle", version: "0.1.0", private: true, type: "module" }, null, 2) + "\n",
  );
}

// 5. Generate original 256x256 PNG application icon (obsidian + emerald/cyan geometric house emblem).
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const tag = Buffer.from(type, "ascii");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([tag, data])), 0);
  return Buffer.concat([len, tag, data, crc]);
}

function renderHoaPixelsRgba(size = 256) {
  const rgba = Buffer.alloc(size * size * 4);
  const cx = size / 2;
  const cy = size / 2;
  const r = size * 0.44;
  const corner = size * 0.19;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const px = (y * size + x) * 4;
      const dx = Math.abs(x - cx) - (r - corner);
      const dy = Math.abs(y - cy) - (r - corner);
      const dist = Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) + Math.min(Math.max(dx, dy), 0) - corner;
      if (dist > 1.0) {
        rgba[px] = 0; rgba[px + 1] = 0; rgba[px + 2] = 0; rgba[px + 3] = 0;
        continue;
      }
      const alpha = dist > -1.0 ? Math.max(0, Math.min(255, Math.round((1 - (dist + 1) / 2) * 255))) : 255;

      // Base dark obsidian gradient + subtle cyan border
      let R = 13 + Math.round((y / size) * 10);
      let G = 19 + Math.round((y / size) * 12);
      let B = 28 + Math.round((y / size) * 16);
      if (dist > -Math.max(1.5, size * 0.02)) {
        R = 34; G = 197; B = 158;
      }

      // Geometric house roof + isolated agent chambers motif
      const nx = (x - cx) / size;
      const ny = (y - cy) / size;
      const roofY = -0.26 + Math.abs(nx) * 0.85;
      const inRoof = Math.abs(nx) <= 0.28 && ny >= roofY - 0.032 && ny <= roofY + 0.032;
      const inWalls = ny >= -0.02 && ny <= 0.24 && (Math.abs(Math.abs(nx) - 0.21) <= 0.024);
      const inFloor = Math.abs(nx) <= 0.23 && Math.abs(ny - 0.24) <= 0.022;
      const inNodeTop = Math.hypot(nx, ny - 0.03) <= 0.042;
      const inNodeLeft = Math.hypot(nx + 0.11, ny - 0.14) <= 0.036;
      const inNodeRight = Math.hypot(nx - 0.11, ny - 0.14) <= 0.036;

      if (inRoof || inWalls || inFloor) {
        R = 56; G = 189; B = 248;
      }
      if (inNodeTop) {
        R = 52; G = 211; B = 153;
      } else if (inNodeLeft) {
        R = 251; G = 191; B = 36;
      } else if (inNodeRight) {
        R = 34; G = 211; B = 238;
      }

      rgba[px] = R; rgba[px + 1] = G; rgba[px + 2] = B; rgba[px + 3] = alpha;
    }
  }
  return rgba;
}

function renderHoaIconPng(size = 256) {
  const rgba = renderHoaPixelsRgba(size);
  const stride = size * 4 + 1;
  const raw = Buffer.alloc(stride * size);
  for (let y = 0; y < size; y++) {
    raw[y * stride] = 0;
    rgba.copy(raw, y * stride + 1, y * size * 4, (y + 1) * size * 4);
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;

  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", deflateSync(raw)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function renderBmpDibForIco(size) {
  const rgba = renderHoaPixelsRgba(size);
  const header = Buffer.alloc(40);
  header.writeUInt32LE(40, 0);
  header.writeInt32LE(size, 4);
  header.writeInt32LE(size * 2, 8); // XOR + AND mask height
  header.writeUInt16LE(1, 12); // planes
  header.writeUInt16LE(32, 14); // 32-bit BGRA
  header.writeUInt32LE(0, 16); // BI_RGB

  const xorMask = Buffer.alloc(size * size * 4);
  const andRowStride = Math.ceil(size / 32) * 4;
  const andMask = Buffer.alloc(andRowStride * size);

  for (let y = 0; y < size; y++) {
    const srcY = size - 1 - y; // bottom-up DIB
    for (let x = 0; x < size; x++) {
      const s = (srcY * size + x) * 4;
      const d = (y * size + x) * 4;
      xorMask[d] = rgba[s + 2];     // B
      xorMask[d + 1] = rgba[s + 1]; // G
      xorMask[d + 2] = rgba[s];     // R
      xorMask[d + 3] = rgba[s + 3]; // A
      if (rgba[s + 3] < 128) {
        andMask[y * andRowStride + (x >> 3)] |= 0x80 >> (x & 7);
      }
    }
  }
  header.writeUInt32LE(xorMask.length + andMask.length, 20);
  return Buffer.concat([header, xorMask, andMask]);
}

function renderHoaIconIco(sizes = [16, 32, 48, 128]) {
  const images = sizes.map(size => ({ size, data: renderBmpDibForIco(size) }));
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2); // ICO
  header.writeUInt16LE(images.length, 4);

  const entries = [];
  let offset = 6 + images.length * 16;
  for (const img of images) {
    const entry = Buffer.alloc(16);
    entry[0] = img.size >= 256 ? 0 : img.size;
    entry[1] = img.size >= 256 ? 0 : img.size;
    entry[2] = 0;
    entry[3] = 0;
    entry.writeUInt16LE(1, 4);
    entry.writeUInt16LE(32, 6);
    entry.writeUInt32LE(img.data.length, 8);
    entry.writeUInt32LE(offset, 12);
    entries.push(entry);
    offset += img.data.length;
  }
  return Buffer.concat([header, ...entries, ...images.map(img => img.data)]);
}

await writeFile(join(distDir, "icon.png"), renderHoaIconPng(256));
await writeFile(join(distDir, "icon.ico"), renderHoaIconIco([16, 32, 48, 128]));

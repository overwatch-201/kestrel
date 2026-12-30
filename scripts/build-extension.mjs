import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";
import postcss from "postcss";
import tailwindcss from "@tailwindcss/postcss";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const outDir = path.join(rootDir, "extension", "dist");
const iconsDir = path.join(outDir, "icons");

fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(iconsDir, { recursive: true });

// 1. Generate 4x-supersampled anti-aliased RGBA PNG icons matching KestrelMark & src/app/icon.svg
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, "ascii");
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function pointInTriangle(px, py, ax, ay, bx, by, cx, cy) {
  const d1 = (px - bx) * (ay - by) - (ax - bx) * (py - by);
  const d2 = (px - cx) * (by - cy) - (bx - cx) * (py - cy);
  const d3 = (px - ax) * (cy - ay) - (cx - ax) * (py - ay);
  const hasNeg = d1 < 0 || d2 < 0 || d3 < 0;
  const hasPos = d1 > 0 || d2 > 0 || d3 > 0;
  return !(hasNeg && hasPos);
}

function generateKestrelIconPng(size) {
  const raw = Buffer.alloc(size * (size * 4 + 1));
  const cx = size / 2;
  const cy = size / 2;
  const cornerR = size * 0.234;
  const scale = size / 64;

  // Normalized 64x64 coordinates matching src/app/icon.svg
  const upperWing = [
    12 * scale,
    19.5 * scale,
    53 * scale,
    12 * scale,
    35.5 * scale,
    34 * scale,
  ];
  const lowerTail = [
    18.8 * scale,
    27.8 * scale,
    35.5 * scale,
    34 * scale,
    25.8 * scale,
    52.5 * scale,
  ];

  const samples = 4; // 4x4 supersampling (16 sub-samples per pixel)

  for (let y = 0; y < size; y++) {
    const rowStart = y * (size * 4 + 1);
    raw[rowStart] = 0; // PNG filter: None

    for (let x = 0; x < size; x++) {
      let rAcc = 0;
      let gAcc = 0;
      let bAcc = 0;
      let aAcc = 0;

      for (let sy = 0; sy < samples; sy++) {
        for (let sx = 0; sx < samples; sx++) {
          const px = x + (sx + 0.5) / samples;
          const py = y + (sy + 0.5) / samples;

          const qx = Math.abs(px - cx) - (size / 2 - cornerR);
          const qy = Math.abs(py - cy) - (size / 2 - cornerR);
          const rectDist =
            Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) +
            Math.min(Math.max(qx, qy), 0) -
            cornerR;

          if (rectDist > 0) continue;

          // Base warm obsidian tile (#181715)
          let r = 24;
          let g = 23;
          let b = 21;

          if (
            pointInTriangle(
              px,
              py,
              upperWing[0],
              upperWing[1],
              upperWing[2],
              upperWing[3],
              upperWing[4],
              upperWing[5]
            )
          ) {
            // Primary terracotta wing (#D97757)
            r = 217;
            g = 119;
            b = 87;
          } else if (
            pointInTriangle(
              px,
              py,
              lowerTail[0],
              lowerTail[1],
              lowerTail[2],
              lowerTail[3],
              lowerTail[4],
              lowerTail[5]
            )
          ) {
            // Secondary pinion facet (60% #D97757 over #181715)
            r = Math.round(24 * 0.4 + 217 * 0.6);
            g = Math.round(23 * 0.4 + 119 * 0.6);
            b = Math.round(21 * 0.4 + 87 * 0.6);
          }

          rAcc += r;
          gAcc += g;
          bAcc += b;
          aAcc += 1;
        }
      }

      const outIdx = rowStart + 1 + x * 4;
      if (aAcc === 0) {
        raw[outIdx] = 0;
        raw[outIdx + 1] = 0;
        raw[outIdx + 2] = 0;
        raw[outIdx + 3] = 0;
      } else {
        raw[outIdx] = Math.round(rAcc / aAcc);
        raw[outIdx + 1] = Math.round(gAcc / aAcc);
        raw[outIdx + 2] = Math.round(bAcc / aAcc);
        raw[outIdx + 3] = Math.round((aAcc / (samples * samples)) * 255);
      }
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6; // RGBA

  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", zlib.deflateSync(raw)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

for (const size of [16, 32, 48, 128]) {
  fs.writeFileSync(
    path.join(iconsDir, `icon-${size}.png`),
    generateKestrelIconPng(size)
  );
}

// 2. Compile Tailwind v4 + shadcn CSS variables
const cssSourcePath = path.join(rootDir, "src", "app", "globals.css");
const cssSource = fs.readFileSync(cssSourcePath, "utf8");
const processedCss = await postcss([tailwindcss()]).process(cssSource, {
  from: cssSourcePath,
  to: path.join(outDir, "styles.css"),
});
fs.writeFileSync(path.join(outDir, "styles.css"), processedCss.css);

// 3. Bundle React + Vercel AI SDK + Groq + Encrypted Key Vault into extension/dist/app.js
await esbuild.build({
  entryPoints: [path.join(rootDir, "extension", "src", "main.tsx")],
  outfile: path.join(outDir, "app.js"),
  bundle: true,
  format: "esm",
  platform: "browser",
  target: ["chrome120"],
  jsx: "automatic",
  minify: true,
  define: {
    "process.env.NODE_ENV": '"production"',
  },
  alias: {
    "@": path.join(rootDir, "src"),
  },
});

// 4. Copy Manifest V3 static files
for (const file of ["manifest.json", "background.js", "sidepanel.html"]) {
  fs.copyFileSync(
    path.join(rootDir, "extension", file),
    path.join(outDir, file)
  );
}

console.log("Built Kestrel Chrome Extension (MV3) -> extension/dist");

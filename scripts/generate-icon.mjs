import fsp from "node:fs/promises";
import path from "node:path";
import zlib from "node:zlib";

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    crc ^= buf[i];
    for (let j = 0; j < 8; j += 1) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, "ascii");
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function encodeRgbaPng(width, height, rgba) {
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (width * 4 + 1);
    raw[rowStart] = 0;
    rgba.copy(raw, rowStart + 1, y * width * 4, (y + 1) * width * 4);
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const compressed = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", compressed),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function renderClipForgeIconRgba(size) {
  const rgba = Buffer.alloc(size * size * 4);
  const radius = size * 0.22;

  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const idx = (y * size + x) * 4;
      const nx = x / (size - 1);
      const ny = y / (size - 1);

      // Rounded-square distance check
      const pad = size * 0.04;
      const cx = Math.max(pad + radius, Math.min(size - 1 - pad - radius, x));
      const cy = Math.max(pad + radius, Math.min(size - 1 - pad - radius, y));
      const dx = x - cx;
      const dy = y - cy;
      const dist = Math.hypot(dx, dy);

      if (dist > radius) {
        rgba[idx + 3] = 0;
        continue;
      }

      // Indigo-to-violet studio gradient background
      let r = Math.round(55 + nx * 44 + ny * 18);
      let g = Math.round(48 + nx * 36 + (1 - ny) * 28);
      let b = Math.round(163 + nx * 72 + (1 - ny) * 16);
      const a = dist > radius - 1.2 ? Math.round(Math.max(0, (radius - dist) / 1.2) * 255) : 255;

      // Clapperboard top slate bar
      if (nx >= 0.22 && nx <= 0.78 && ny >= 0.24 && ny <= 0.36) {
        const stripe = Math.floor((nx * 10 - ny * 4) * 2) % 2 === 0;
        if (stripe) {
          r = 248;
          g = 250;
          b = 252;
        } else {
          r = 30;
          g = 27;
          b = 75;
        }
      }

      // Clapperboard body
      if (nx >= 0.22 && nx <= 0.78 && ny >= 0.38 && ny <= 0.76) {
        r = 15;
        g = 23;
        b = 42;

        // Play triangle inside body (white/emerald accent)
        const triY = (ny - 0.57) / 0.13;
        const triMaxX = 0.42 + (1 - Math.abs(triY)) * 0.19;
        if (Math.abs(triY) <= 1 && nx >= 0.42 && nx <= triMaxX) {
          r = 16;
          g = 185;
          b = 129;
        }
      }

      // Subtle border highlight
      if (dist > radius - 2.5 && dist <= radius - 1.0) {
        r = Math.min(255, r + 40);
        g = Math.min(255, g + 40);
        b = Math.min(255, b + 40);
      }

      rgba[idx] = r;
      rgba[idx + 1] = g;
      rgba[idx + 2] = b;
      rgba[idx + 3] = a;
    }
  }

  return rgba;
}

function buildIcoFromPngBuffers(entries) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type = ICO
  header.writeUInt16LE(entries.length, 4);

  const dirEntries = [];
  let offset = 6 + entries.length * 16;
  for (const entry of entries) {
    const dir = Buffer.alloc(16);
    dir[0] = entry.size >= 256 ? 0 : entry.size;
    dir[1] = entry.size >= 256 ? 0 : entry.size;
    dir[2] = 0;
    dir[3] = 0;
    dir.writeUInt16LE(1, 4); // planes
    dir.writeUInt16LE(32, 6); // bpp
    dir.writeUInt32LE(entry.png.length, 8);
    dir.writeUInt32LE(offset, 12);
    dirEntries.push(dir);
    offset += entry.png.length;
  }

  return Buffer.concat([header, ...dirEntries, ...entries.map((e) => e.png)]);
}

async function main() {
  const assetsDir = path.resolve(process.cwd(), "assets");
  await fsp.mkdir(assetsDir, { recursive: true });

  const sizes = [16, 32, 48, 64, 256];
  const pngEntries = sizes.map((size) => {
    const rgba = renderClipForgeIconRgba(size);
    return { size, png: encodeRgbaPng(size, size, rgba) };
  });

  const png256 = pngEntries.find((e) => e.size === 256).png;
  const icoBuf = buildIcoFromPngBuffers(pngEntries);

  await fsp.writeFile(path.join(assetsDir, "icon.png"), png256);
  await fsp.writeFile(path.join(assetsDir, "icon.ico"), icoBuf);

  console.log(
    `Generated assets/icon.png (${png256.length} bytes) and assets/icon.ico (${icoBuf.length} bytes)`
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

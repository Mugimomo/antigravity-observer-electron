#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const PROJECT_ROOT = path.resolve(__dirname, '..');
const SRC_PNG = path.join(PROJECT_ROOT, 'assets', 'logo.png');
const OUT_ICO = path.join(PROJECT_ROOT, 'build', 'icon.ico');

function createPngIco(pngBuf) {
  // Validate PNG signature
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (pngBuf.length < 24 || !pngBuf.subarray(0, 8).equals(sig)) {
    throw new Error('assets/logo.png 不是有效的 PNG 文件');
  }
  const width = pngBuf.readUInt32BE(16);
  const height = pngBuf.readUInt32BE(20);
  // ICO ICONDIR (6 bytes) + 1 ICONDIRENTRY (16 bytes) + PNG payload
  const header = Buffer.alloc(22);
  header.writeUInt16LE(0, 0); // Reserved
  header.writeUInt16LE(1, 2); // Type: 1 = ICO
  header.writeUInt16LE(1, 4); // Image count: 1
  header.writeUInt8(width >= 256 ? 0 : width, 6); // 0 means 256px in ICO spec
  header.writeUInt8(height >= 256 ? 0 : height, 7);
  header.writeUInt8(0, 8); // Color palette
  header.writeUInt8(0, 9); // Reserved
  header.writeUInt16LE(1, 10); // Color planes
  header.writeUInt16LE(32, 12); // Bits per pixel
  header.writeUInt32LE(pngBuf.length, 14); // Image byte size
  header.writeUInt32LE(22, 18); // Offset to PNG payload
  return Buffer.concat([header, pngBuf]);
}

function ensureIcon() {
  if (!fs.existsSync(SRC_PNG)) {
    throw new Error(`找不到源图标: ${SRC_PNG}`);
  }
  fs.mkdirSync(path.dirname(OUT_ICO), { recursive: true });
  const pngBuf = fs.readFileSync(SRC_PNG);
  const icoBuf = createPngIco(pngBuf);
  fs.writeFileSync(OUT_ICO, icoBuf);
  return OUT_ICO;
}

if (require.main === module) {
  const out = ensureIcon();
  console.log(`[gen-icon] OK -> ${path.relative(PROJECT_ROOT, out)}`);
}

module.exports = { ensureIcon, createPngIco };

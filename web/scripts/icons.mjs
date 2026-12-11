// 生成浏览器标签页 / 系统图标（PWA + apple-touch + ico）
// 用法：node scripts/icons.mjs
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import sharp from 'sharp';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const pub = (...p) => path.join(root, 'public', ...p);

const iconSvg = await readFile(pub('icon.svg'));
const maskableSvg = await readFile(pub('icon-maskable.svg'));
const tileSvg = await readFile(pub('icon-tile.svg'));

const pngAt = (src, size) => sharp(src, { density: 384 }).resize(size, size, { fit: 'contain' }).png({ compressionLevel: 9 }).toBuffer();

const targets = [
  ['favicon-32.png', iconSvg, 32],
  ['favicon-192.png', tileSvg, 192],
  ['apple-touch-icon.png', tileSvg, 180],
  ['pwa-192.png', tileSvg, 192],
  ['pwa-512.png', tileSvg, 512],
  ['maskable-512.png', maskableSvg, 512],
];

const pngs = {};
for (const [name, src, size] of targets) {
  const buf = await pngAt(src, size);
  pngs[name] = buf;
  await writeFile(pub(name), buf);
  console.log('wrote', name, buf.length, 'bytes');
}

// favicon.ico：把 16/32/48 的 PNG 直接塞进 ICO（现代浏览器都支持 PNG-in-ICO）
const icoSizes = [16, 32, 48];
const icoPngs = [];
for (const s of icoSizes) icoPngs.push(await pngAt(iconSvg, s));

const header = Buffer.alloc(6);
header.writeUInt16LE(0, 0); // reserved
header.writeUInt16LE(1, 2); // type: icon
header.writeUInt16LE(icoPngs.length, 4);

const entries = [];
let offset = 6 + 16 * icoPngs.length;
icoPngs.forEach((buf, i) => {
  const e = Buffer.alloc(16);
  e.writeUInt8(icoSizes[i] >= 256 ? 0 : icoSizes[i], 0);
  e.writeUInt8(icoSizes[i] >= 256 ? 0 : icoSizes[i], 1);
  e.writeUInt8(0, 2); // palette
  e.writeUInt8(0, 3); // reserved
  e.writeUInt16LE(1, 4); // planes
  e.writeUInt16LE(32, 6); // bpp
  e.writeUInt32LE(buf.length, 8);
  e.writeUInt32LE(offset, 12);
  offset += buf.length;
  entries.push(e);
});

const ico = Buffer.concat([header, ...entries, ...icoPngs]);
await writeFile(pub('favicon.ico'), ico);
console.log('wrote favicon.ico', ico.length, 'bytes');

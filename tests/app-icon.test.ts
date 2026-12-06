import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function png(relative: string) {
  const bytes = fs.readFileSync(path.join(ROOT, relative));
  assert.deepEqual(bytes.subarray(0, 8), PNG, `${relative} is a PNG`);
  return {
    width: bytes.readUInt32BE(16),
    height: bytes.readUInt32BE(20),
    bitDepth: bytes[24],
    colorType: bytes[25],
  };
}

test('the app icon family has the expected sizes and formats', () => {
  const ios = png('ios/FinanceHub/Resources/AppIcon.png');
  assert.deepEqual(
    { width: ios.width, height: ios.height, bitDepth: ios.bitDepth, colorType: ios.colorType },
    { width: 1024, height: 1024, bitDepth: 8, colorType: 2 },
    'the iOS master is a 1024 RGB PNG with no alpha',
  );

  const touch = png('app/public/financehub-logo.png');
  assert.deepEqual([touch.width, touch.height, touch.colorType], [180, 180, 2], 'apple-touch is 180 RGB');

  for (const size of [192, 512]) {
    const icon = png(`app/public/icon-${size}.png`);
    assert.deepEqual([icon.width, icon.height, icon.colorType], [size, size, 2], `PWA icon ${size}`);
  }

  const favicon = png('app/public/favicon-32.png');
  assert.deepEqual([favicon.width, favicon.height, favicon.colorType], [32, 32, 6], 'the favicon is vector-derived RGBA');

  const badge = png('app/public/notification-badge.png');
  assert.deepEqual([badge.width, badge.height, badge.colorType], [96, 96, 6], 'the notification badge is transparent RGBA');
});

test('the PWA manifest references shipped icons with matching sizes', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'app/public/manifest.webmanifest'), 'utf8')) as {
    icons: { src: string; sizes: string; type: string; purpose: string }[];
  };
  assert.deepEqual(manifest.icons.map((icon) => icon.src), ['/icon-192.png', '/icon-512.png']);
  for (const icon of manifest.icons) {
    const file = path.join(ROOT, 'app/public', icon.src.replace(/^\//, ''));
    assert.ok(fs.existsSync(file), `${icon.src} exists`);
    const meta = png(path.relative(ROOT, file));
    assert.equal(icon.sizes, `${meta.width}x${meta.height}`, `${icon.src} size matches the manifest`);
  }
  assert.match(manifest.icons[1].purpose, /maskable/, 'the full-bleed 512 icon is maskable');

  const html = fs.readFileSync(path.join(ROOT, 'app/index.html'), 'utf8');
  assert.match(html, /apple-touch-icon" sizes="180x180" href="\/financehub-logo.png"/);
  assert.match(html, /icon" href="\/favicon-32.png" type="image\/png" sizes="32x32"/);

  const sw = fs.readFileSync(path.join(ROOT, 'app/public/sw.js'), 'utf8');
  assert.match(sw, /badge: '\/notification-badge\.png'/, 'notifications use the monochrome badge');
  assert.match(sw, /SHELL = \[[^\]]*'\/notification-badge\.png'/, 'the shell caches the badge');
});

test('the Windows ICO carries every declared size as PNG data', () => {
  const bytes = fs.readFileSync(path.join(ROOT, 'build/icon.ico'));
  assert.equal(bytes.readUInt16LE(0), 0, 'reserved header');
  assert.equal(bytes.readUInt16LE(2), 1, 'icon resource type');
  const count = bytes.readUInt16LE(4);
  assert.equal(count, 6);
  const sizes: number[] = [];
  for (let index = 0; index < count; index += 1) {
    const entry = 6 + index * 16;
    const width = bytes.readUInt8(entry) || 256;
    const height = bytes.readUInt8(entry + 1) || 256;
    const length = bytes.readUInt32LE(entry + 8);
    const offset = bytes.readUInt32LE(entry + 12);
    assert.equal(width, height, 'square icon entry');
    assert.equal(bytes.readUInt16LE(entry + 6), 32, '32-bit entry');
    assert.deepEqual(bytes.subarray(offset, offset + 8), PNG, `${width}px entry is PNG`);
    assert.ok(offset + length <= bytes.length, 'entry stays inside the file');
    sizes.push(width);
  }
  assert.deepEqual(sizes, [256, 128, 64, 48, 32, 16]);
});

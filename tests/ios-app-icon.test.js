// The iOS app icon must exist, be the 1024x1024 universal size that Contents.json names, and be
// opaque (no alpha channel or tRNS transparency). App Store review rejects an icon with alpha.
// Guards against the file being dropped or replaced in a later edit (store rules section 4).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const setDir = join(root, 'mobile/ios/App/App/Assets.xcassets/AppIcon.appiconset');
const contents = JSON.parse(readFileSync(join(setDir, 'Contents.json'), 'utf8'));

test('the App Store icon is declared as one 1024x1024 universal iOS image', () => {
  const icons = contents.images.filter((i) => i.idiom === 'universal' && i.platform === 'ios');
  assert.equal(icons.length, 1, 'exactly one universal iOS icon');
  assert.equal(icons[0].size, '1024x1024');
  assert.match(icons[0].filename, /\.png$/);
});

test('the icon file named in Contents.json exists and is a PNG of 1024x1024 pixels', () => {
  const filename = contents.images[0].filename;
  const png = readFileSync(join(setDir, filename));
  assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', 'PNG signature');
  assert.equal(png.subarray(12, 16).toString('latin1'), 'IHDR', 'IHDR is the first chunk');
  assert.equal(png.readUInt32BE(16), 1024, 'width');
  assert.equal(png.readUInt32BE(20), 1024, 'height');
});

test('the icon is opaque: colour type has no alpha channel and there is no tRNS transparency chunk', () => {
  const png = readFileSync(join(setDir, contents.images[0].filename));
  const colourType = png[25];
  // PNG colour types: 0 grey, 2 RGB, 3 palette (ok when no alpha in tRNS), 4 grey+alpha, 6 RGBA.
  assert.ok(colourType !== 4 && colourType !== 6, `colour type ${colourType} has an alpha channel`);
  assert.equal(png.indexOf('tRNS'), -1, 'no tRNS transparency chunk');
});

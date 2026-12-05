// ============================================================
// Stored images are what their bytes say, not what their label says
// (2026-12 security hardening). Route-level cases for the logo and the
// avatar live in branding.test.js and api-contract-fixes.test.js.
// ============================================================
import test from 'node:test';
import assert from 'node:assert/strict';
import { sniffImageType, sniffBase64Image } from '../src/imageSniff.js';
import { parseLogo } from '../src/services/branding.js';
import { saveImage, deleteObject } from '../src/storage.js';

const pad = (head) => Buffer.concat([Buffer.from(head), Buffer.alloc(16)]);
const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
// A real 64x64 PNG (large enough for saveImage's dimension check).
const PNG_64 = 'iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAYAAACqaXHeAAAAmElEQVR4nO3QoREAIBDAsB8CgWX/IWGMCCrie521z/3Z6ACtATpAa4AO0BqgA7QG6ACtATpAa4AO0BqgA7QG6ACtATpAa4AO0BqgA7QG6ACtATpAa4AO0BqgA7QG6ACtATpAa4AO0BqgA7QG6ACtATpAa4AO0BqgA7QG6ACtATpAa4AO0BqgA7QG6ACtATpAa4AO0BqgA7QG6ACtATpAa4AO0BqgA7QHACfBLQ84XmAAAAAASUVORK5CYII=';
const page = (s) => Buffer.from(s).toString('base64');

test('each allowed image signature is recognised; documents and scripts are not', () => {
  assert.equal(sniffImageType(pad(PNG_SIG)), 'image/png');
  assert.equal(sniffImageType(pad([0xff, 0xd8, 0xff, 0xe0])), 'image/jpeg');
  assert.equal(sniffImageType(pad('GIF89a')), 'image/gif');
  assert.equal(sniffImageType(pad('GIF87a')), 'image/gif');
  assert.equal(sniffImageType(Buffer.from('RIFF\x24\x00\x00\x00WEBPVP8 ', 'latin1')), 'image/webp');
  for (const notImage of ['<html><script>x</script></html>', '<svg xmlns="http://www.w3.org/2000/svg"/>',
    '%PDF-1.7\n%....', 'PK\x03\x04zipzipzipzip', 'RIFF\x24\x00\x00\x00WAVEfmt ', '\x89PNG']) {
    assert.equal(sniffImageType(Buffer.from(notImage, 'latin1')), null, JSON.stringify(notImage));
  }
  assert.equal(sniffImageType(null), null);
  assert.equal(sniffBase64Image(PNG_64), 'image/png', 'reads only the first bytes of base64');
  assert.equal(sniffBase64Image(page('<html>hello world</html>')), null);
});

test('parseLogo goes by the bytes: a page labelled PNG is refused, a GIF is not a logo type', () => {
  assert.ok(parseLogo(`data:image/png;base64,${page('<html><script>alert(1)</script></html>')}`).error);
  assert.ok(parseLogo(`data:image/png;base64,${pad('GIF89a').toString('base64')}`).error);
  assert.equal(parseLogo(`data:image/jpeg;base64,${PNG_64}`).mime, 'image/png', 'mislabelled image -> its real type');
});

test('saveImage refuses a non-image labelled as one and files a real image under its real extension', async () => {
  await assert.rejects(() => saveImage({ dataUrl: `data:image/png;base64,${page('<html><script>alert(1)</script></html>'.repeat(4))}`, clientId: 'c1' }),
    /Invalid or unsupported image/);
  await assert.rejects(() => saveImage({ dataUrl: `data:image/jpeg;base64,${page('%PDF-1.7 '.repeat(8))}`, clientId: 'c1' }),
    /Invalid or unsupported image/);
  const saved = await saveImage({ dataUrl: `data:image/jpeg;base64,${PNG_64}`, clientId: 'c_sniff', scope: 'photos', fileId: 'sniff1' });
  try {
    assert.ok(saved.storageKey.endsWith('.png'), saved.storageKey);
  } finally {
    await deleteObject(saved.storageKey);
  }
});

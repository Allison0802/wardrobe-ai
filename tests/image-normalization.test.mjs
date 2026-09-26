import assert from "node:assert/strict";
import { test } from "node:test";
import sharp from "sharp";
import { cropNormalizedImage, detectImageType, normalizeUploadedImage } from "../scripts/image-normalization.mjs";

test("detects supported MIME types and generic iPhone HEIC/HEIF uploads", () => {
  assert.equal(detectImageType({ filename: "photo.jpg", mimeType: "image/jpeg" }), "jpeg");
  assert.equal(detectImageType({ filename: "IMG.HEIC", mimeType: "application/octet-stream" }), "heic");
  assert.equal(detectImageType({ filename: "IMG.HeIf", mimeType: "" }), "heif");
  assert.throws(() => detectImageType({ filename: "photo.gif", mimeType: "image/gif" }), /Unsupported image type/);
});

test("normalizes JPEG, PNG, and WebP without changing the source", async () => {
  for (const [format, mimeType] of [["jpeg", "image/jpeg"], ["png", "image/png"], ["webp", "image/webp"]]) {
    const original = await sharp({ create: { width: 3000, height: 1500, channels: 3, background: "red" } }).toFormat(format).toBuffer();
    const savedOriginal = Buffer.from(original);
    const result = await normalizeUploadedImage({ bytes: original, filename: `photo.${format}`, mimeType });
    assert.deepEqual(original, savedOriginal);
    assert.equal(result.sourceType, format);
    assert.equal(result.mimeType, "image/webp");
    assert.equal(result.width, 2048);
    assert.equal(result.height, 1024);
    assert.equal((await sharp(result.bytes).metadata()).format, "webp");
  }
});

test("auto-orients a small JPEG without upscaling", async () => {
  const original = await sharp({ create: { width: 8, height: 4, channels: 3, background: "blue" } })
    .jpeg().withMetadata({ orientation: 6 }).toBuffer();
  const result = await normalizeUploadedImage({ bytes: original, mimeType: "image/jpeg" });
  assert.equal(result.width, 4);
  assert.equal(result.height, 8);
  assert.equal((await sharp(result.bytes).metadata()).orientation, undefined);
});

test("reports corrupt HEIC and empty uploads explicitly", async () => {
  await assert.rejects(normalizeUploadedImage({ bytes: Buffer.from("not-a-photo"), filename: "IMG.HEIC", mimeType: "" }), /Cannot decode HEIC image/);
  await assert.rejects(normalizeUploadedImage({ bytes: Buffer.alloc(0), filename: "empty.jpg", mimeType: "image/jpeg" }), /empty or corrupt/);
});

test("crops normalized [ymin, xmin, ymax, xmax] coordinates on the WebP derivative", async () => {
  const left = await sharp({ create: { width: 50, height: 100, channels: 3, background: "red" } }).png().toBuffer();
  const right = await sharp({ create: { width: 50, height: 100, channels: 3, background: "blue" } }).png().toBuffer();
  const source = await sharp({ create: { width: 100, height: 100, channels: 3, background: "white" } })
    .composite([{ input: left, left: 0, top: 0 }, { input: right, left: 50, top: 0 }]).png().toBuffer();
  const normalized = await normalizeUploadedImage({ bytes: source, mimeType: "image/png" });
  const crop = await cropNormalizedImage(normalized.bytes, [0, 500, 1000, 1000]);
  const { data, info } = await sharp(crop).raw().toBuffer({ resolveWithObject: true });
  assert.equal(info.format, "raw");
  assert.equal(info.width, 50);
  assert.equal(info.height, 100);
  assert.ok(data[2] > data[0]);
  assert.equal((await sharp(crop).metadata()).format, "webp");
  await assert.rejects(cropNormalizedImage(normalized.bytes, [500, 500, 500, 1000]), /Invalid normalized image bounding box/);
});

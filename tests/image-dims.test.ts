import { describe, expect, it } from 'vitest';
import { probeImageDimensions } from '../src/main/image-dims.js';

function be16(bytes: Uint8Array, offset: number, value: number): void {
  bytes[offset] = (value >>> 8) & 0xff;
  bytes[offset + 1] = value & 0xff;
}

function be32(bytes: Uint8Array, offset: number, value: number): void {
  bytes[offset] = (value >>> 24) & 0xff;
  bytes[offset + 1] = (value >>> 16) & 0xff;
  bytes[offset + 2] = (value >>> 8) & 0xff;
  bytes[offset + 3] = value & 0xff;
}

function le16(bytes: Uint8Array, offset: number, value: number): void {
  bytes[offset] = value & 0xff;
  bytes[offset + 1] = (value >>> 8) & 0xff;
}

function le24(bytes: Uint8Array, offset: number, value: number): void {
  bytes[offset] = value & 0xff;
  bytes[offset + 1] = (value >>> 8) & 0xff;
  bytes[offset + 2] = (value >>> 16) & 0xff;
}

function le32(bytes: Uint8Array, offset: number, value: number): void {
  bytes[offset] = value & 0xff;
  bytes[offset + 1] = (value >>> 8) & 0xff;
  bytes[offset + 2] = (value >>> 16) & 0xff;
  bytes[offset + 3] = (value >>> 24) & 0xff;
}

/** Signature + IHDR width/height fields; enough for a header probe, not a real image. */
function png(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(24);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  be32(bytes, 16, width);
  be32(bytes, 20, height);
  return bytes;
}

/** SOI, one APP0 segment, then an SOF0 frame header. */
function jpeg(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(24);
  bytes.set([0xff, 0xd8], 0);
  bytes.set([0xff, 0xe0, 0x00, 0x04], 2);
  bytes.set([0xff, 0xc0], 8);
  be16(bytes, 10, 0x0011);
  bytes[12] = 0x08;
  be16(bytes, 13, height);
  be16(bytes, 15, width);
  return bytes;
}

/**
 * SOI, APP1 chunks totalling ~70 KiB (a segment length field is 16-bit, so real
 * ICC/EXIF/XMP blobs arrive as several chunks), then an SOF0 frame header.
 */
function jpegWithLargeApp1(width: number, height: number): Uint8Array {
  const payloadLengths = [65_533, 5000];
  const sofAt = payloadLengths.reduce((at, n) => at + 4 + n, 2);
  const bytes = new Uint8Array(sofAt + 19);
  bytes.set([0xff, 0xd8], 0);
  let at = 2;
  for (const payloadLength of payloadLengths) {
    bytes.set([0xff, 0xe1], at);
    be16(bytes, at + 2, payloadLength + 2);
    at += 4 + payloadLength;
  }
  bytes.set([0xff, 0xc0], sofAt);
  be16(bytes, sofAt + 2, 0x0011);
  bytes[sofAt + 4] = 0x08;
  be16(bytes, sofAt + 5, height);
  be16(bytes, sofAt + 7, width);
  return bytes;
}

function gif(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(10);
  bytes.set([0x47, 0x49, 0x46, 0x38, 0x39, 0x61], 0);
  le16(bytes, 6, width);
  le16(bytes, 8, height);
  return bytes;
}

function bmp(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(54);
  bytes.set([0x42, 0x4d], 0);
  le32(bytes, 18, width >>> 0);
  le32(bytes, 22, height >>> 0);
  return bytes;
}

function webpChunk(fourCc: string, size = 30): Uint8Array {
  const bytes = new Uint8Array(size);
  bytes.set([0x52, 0x49, 0x46, 0x46], 0);
  le32(bytes, 4, size - 8);
  bytes.set([0x57, 0x45, 0x42, 0x50], 8);
  for (let i = 0; i < 4; i++) bytes[12 + i] = fourCc.charCodeAt(i);
  return bytes;
}

function webpLossy(width: number, height: number): Uint8Array {
  const bytes = webpChunk('VP8 ');
  le16(bytes, 26, width);
  le16(bytes, 28, height);
  return bytes;
}

function webpLossless(width: number, height: number): Uint8Array {
  const bytes = webpChunk('VP8L', 25);
  const w = width - 1;
  const h = height - 1;
  bytes[21] = w & 0xff;
  bytes[22] = ((w >>> 8) & 0x3f) | ((h & 0x03) << 6);
  bytes[23] = (h >>> 2) & 0xff;
  bytes[24] = (h >>> 10) & 0x0f;
  return bytes;
}

function webpExtended(width: number, height: number): Uint8Array {
  const bytes = webpChunk('VP8X');
  le24(bytes, 24, width - 1);
  le24(bytes, 27, height - 1);
  return bytes;
}

function ico(width: number, height: number, count = 1): Uint8Array {
  const bytes = new Uint8Array(22);
  bytes.set([0x00, 0x00, 0x01, 0x00], 0);
  le16(bytes, 4, count);
  bytes[6] = width === 256 ? 0 : width;
  bytes[7] = height === 256 ? 0 : height;
  return bytes;
}

describe('probeImageDimensions', () => {
  it('reads PNG width and height', () => {
    expect(probeImageDimensions(png(1234, 567))).toEqual({ width: 1234, height: 567 });
  });

  it('reads JPEG dimensions from an SOF segment', () => {
    expect(probeImageDimensions(jpeg(1920, 1080))).toEqual({ width: 1920, height: 1080 });
  });

  it('reads JPEG dimensions from an SOF segment past a large APP1 block', () => {
    expect(probeImageDimensions(jpegWithLargeApp1(640, 480))).toEqual({ width: 640, height: 480 });
  });

  it('skips fill bytes and standalone JPEG markers', () => {
    const bytes = new Uint8Array(28);
    bytes.set([0xff, 0xd8], 0);
    // Fill bytes: two 0xFF in a row are skipped one at a time.
    bytes.set([0xff, 0xff, 0xe0, 0x00, 0x04], 2);
    // RST0 is standalone: no length field, so advance by two.
    bytes.set([0xff, 0xd0], 9);
    bytes.set([0xff, 0x02, 0x00, 0x02], 11);
    bytes.set([0xff, 0xc2], 15);
    be16(bytes, 17, 0x0011);
    bytes[19] = 0x08;
    be16(bytes, 20, 720);
    be16(bytes, 22, 1280);
    expect(probeImageDimensions(bytes)).toEqual({ width: 1280, height: 720 });
  });

  it('reads GIF width and height', () => {
    expect(probeImageDimensions(gif(64, 48))).toEqual({ width: 64, height: 48 });
  });

  it('reads BMP dimensions and tolerates a negative (top-down) height', () => {
    expect(probeImageDimensions(bmp(320, 200))).toEqual({ width: 320, height: 200 });
    expect(probeImageDimensions(bmp(320, -200))).toEqual({ width: 320, height: 200 });
  });

  it('reads WebP VP8 (lossy) dimensions', () => {
    expect(probeImageDimensions(webpLossy(640, 480))).toEqual({ width: 640, height: 480 });
  });

  it('reads WebP VP8L (lossless) dimensions', () => {
    expect(probeImageDimensions(webpLossless(258, 300))).toEqual({ width: 258, height: 300 });
  });

  it('reads WebP VP8X (extended) dimensions', () => {
    expect(probeImageDimensions(webpExtended(1000, 500))).toEqual({ width: 1000, height: 500 });
  });

  it('reads ICO dimensions, mapping a stored 0 to 256', () => {
    expect(probeImageDimensions(ico(16, 32))).toEqual({ width: 16, height: 32 });
    expect(probeImageDimensions(ico(256, 256))).toEqual({ width: 256, height: 256 });
  });

  it('returns null for unknown or empty input', () => {
    expect(probeImageDimensions(new Uint8Array(0))).toBeNull();
    expect(probeImageDimensions(new Uint8Array(64))).toBeNull();
    expect(probeImageDimensions(new Uint8Array([0x50, 0x4b, 0x03, 0x04]))).toBeNull();
  });

  it('returns null for truncated headers', () => {
    expect(probeImageDimensions(png(10, 10).subarray(0, 20))).toBeNull();
    expect(probeImageDimensions(jpeg(10, 10).subarray(0, 12))).toBeNull();
    expect(probeImageDimensions(gif(10, 10).subarray(0, 8))).toBeNull();
    expect(probeImageDimensions(bmp(10, 10).subarray(0, 24))).toBeNull();
    expect(probeImageDimensions(webpLossy(10, 10).subarray(0, 28))).toBeNull();
    expect(probeImageDimensions(webpLossless(10, 10).subarray(0, 23))).toBeNull();
    expect(probeImageDimensions(webpExtended(10, 10).subarray(0, 27))).toBeNull();
    expect(probeImageDimensions(ico(10, 10).subarray(0, 6))).toBeNull();
  });

  it('returns null for zero dimensions or an empty ICO directory', () => {
    expect(probeImageDimensions(png(0, 10))).toBeNull();
    expect(probeImageDimensions(gif(0, 10))).toBeNull();
    expect(probeImageDimensions(ico(16, 16, 0))).toBeNull();
  });
});

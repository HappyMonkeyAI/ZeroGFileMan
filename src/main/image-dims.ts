/**
 * Header-only image dimension probes.
 *
 * The preview pane follows the selection, and its synchronous
 * `nativeImage.createFromPath` fallback decodes at full resolution before the
 * display resize happens. A legal file can therefore declare a canvas whose
 * RGBA buffer is far larger than the file itself, so the header is read first
 * and oversized images are refused before any decode runs.
 */

/** Largest width × height (pixels) allowed through the synchronous decode fallback. */
export const IMAGE_FALLBACK_MAX_PIXELS = 40_000_000;

export type ImageDimensions = { width: number; height: number };

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const GIF_SIGNATURE = [0x47, 0x49, 0x46, 0x38];
const ICO_SIGNATURE = [0x00, 0x00, 0x01, 0x00];

/** SOF0–SOF3, SOF5–SOF7, SOF9–SOF11, SOF13–SOF15 carry the frame size. */
const SOF_MARKERS = new Set([
  0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf
]);

function matches(bytes: Uint8Array, signature: readonly number[], offset = 0): boolean {
  if (bytes.length < offset + signature.length) return false;
  return signature.every((byte, index) => bytes[offset + index] === byte);
}

function be16(bytes: Uint8Array, at: number): number {
  return (bytes[at] << 8) | bytes[at + 1];
}

function be32(bytes: Uint8Array, at: number): number {
  return bytes[at] * 0x1000000 + (bytes[at + 1] << 16) + (bytes[at + 2] << 8) + bytes[at + 3];
}

function le16(bytes: Uint8Array, at: number): number {
  return bytes[at] | (bytes[at + 1] << 8);
}

function le24(bytes: Uint8Array, at: number): number {
  return bytes[at] | (bytes[at + 1] << 8) | (bytes[at + 2] << 16);
}

function le32(bytes: Uint8Array, at: number): number {
  return (bytes[at] | (bytes[at + 1] << 8) | (bytes[at + 2] << 16)) + bytes[at + 3] * 0x1000000;
}

/** Signed 32-bit read, used for the BMP fields that may be negative. */
function le32Signed(bytes: Uint8Array, at: number): number {
  const value = le32(bytes, at);
  return value > 0x7fffffff ? value - 0x100000000 : value;
}

function pngDimensions(bytes: Uint8Array): ImageDimensions | null {
  if (bytes.length < 24) return null;
  // IHDR is the first chunk: width at 16, height at 20.
  return { width: be32(bytes, 16), height: be32(bytes, 20) };
}

function jpegDimensions(bytes: Uint8Array): ImageDimensions | null {
  let i = 2;
  while (i + 1 < bytes.length && bytes[i] === 0xff) {
    const marker = bytes[i + 1];
    if (marker === 0xff) {
      // Fill byte: skip just the one so the 0xFF-prefixed next marker parses.
      i++;
      continue;
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      // TEM and RSTn are standalone; everything else carries a length field.
      i += 2;
      continue;
    }
    if (i + 4 > bytes.length) return null;
    const segmentLength = be16(bytes, i + 2);
    if (segmentLength < 2) return null;
    if (SOF_MARKERS.has(marker)) {
      if (i + 9 > bytes.length) return null;
      // Length(2) + precision(1) precede the two 16-bit frame dimensions.
      return { width: be16(bytes, i + 7), height: be16(bytes, i + 5) };
    }
    i += 2 + segmentLength;
  }
  return null;
}

function gifDimensions(bytes: Uint8Array): ImageDimensions | null {
  if (bytes.length < 10) return null;
  return { width: le16(bytes, 6), height: le16(bytes, 8) };
}

function bmpDimensions(bytes: Uint8Array): ImageDimensions | null {
  if (bytes.length < 26) return null;
  const width = le32Signed(bytes, 18);
  // A negative height only means the rows are stored top-down.
  const height = Math.abs(le32Signed(bytes, 22));
  if (width <= 0 || height <= 0) return null;
  return { width, height };
}

function webpDimensions(bytes: Uint8Array): ImageDimensions | null {
  if (bytes.length < 16) return null;
  if (matches(bytes, [0x56, 0x50, 0x38, 0x20], 12)) {
    // "VP8 ": lossy bitstream, 14-bit dimensions after the 3-byte frame tag.
    if (bytes.length < 30) return null;
    return { width: le16(bytes, 26) & 0x3fff, height: le16(bytes, 28) & 0x3fff };
  }
  if (matches(bytes, [0x56, 0x50, 0x38, 0x4c], 12)) {
    // "VP8L": 14-bit (width - 1) then 14-bit (height - 1), bit-packed.
    if (bytes.length < 25) return null;
    const width = (bytes[21] | ((bytes[22] & 0x3f) << 8)) + 1;
    const height = ((bytes[22] >> 6) | (bytes[23] << 2) | ((bytes[24] & 0x0f) << 10)) + 1;
    return { width, height };
  }
  if (matches(bytes, [0x56, 0x50, 0x38, 0x58], 12)) {
    // "VP8X": 24-bit (canvas size - 1) fields.
    if (bytes.length < 30) return null;
    return { width: le24(bytes, 24) + 1, height: le24(bytes, 27) + 1 };
  }
  return null;
}

function icoDimensions(bytes: Uint8Array): ImageDimensions | null {
  if (bytes.length < 22) return null;
  const count = le16(bytes, 4);
  if (count < 1) return null;
  // A stored 0 means 256 px.
  return { width: bytes[6] || 256, height: bytes[7] || 256 };
}

/** Read dimensions from an image header; null when the format is unknown or truncated. */
export function probeImageDimensions(bytes: Uint8Array): ImageDimensions | null {
  let size: ImageDimensions | null;
  if (matches(bytes, PNG_SIGNATURE)) {
    size = pngDimensions(bytes);
  } else if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    size = jpegDimensions(bytes);
  } else if (matches(bytes, GIF_SIGNATURE)) {
    size = gifDimensions(bytes);
  } else if (bytes.length >= 2 && bytes[0] === 0x42 && bytes[1] === 0x4d) {
    size = bmpDimensions(bytes);
  } else if (
    matches(bytes, [0x52, 0x49, 0x46, 0x46]) &&
    matches(bytes, [0x57, 0x45, 0x42, 0x50], 8)
  ) {
    size = webpDimensions(bytes);
  } else if (matches(bytes, ICO_SIGNATURE)) {
    size = icoDimensions(bytes);
  } else {
    return null;
  }
  if (!size || size.width <= 0 || size.height <= 0) return null;
  return size;
}

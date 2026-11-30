import { lstat, open } from 'node:fs/promises';
import { nativeImage, type NativeImage } from 'electron';
import { isThumbnailCandidate, THUMBNAIL_MAX_BYTES } from '../shared/listing-view.js';
import { IMAGE_FALLBACK_MAX_PIXELS, probeImageDimensions } from './image-dims.js';
import { resolveLocalPath } from './local-fs.js';

export type ThumbnailResult = {
  dataUrl: string;
  width: number;
  height: number;
};

export type DecodedImage = ThumbnailResult;

/**
 * Bytes read for the pre-decode header probe. JPEGs routinely carry 100 KB+ of
 * ICC/EXIF/XMP APPn segments before the SOF marker, so a smaller window would
 * reject files the synchronous fallback can actually decode.
 */
const IMAGE_HEADER_PROBE_BYTES = 1024 * 1024;

/** Read a file's leading bytes so the header can be probed before decoding. */
async function readHeader(target: string): Promise<Uint8Array | null> {
  let handle;
  try {
    handle = await open(target, 'r');
    const buffer = Buffer.alloc(IMAGE_HEADER_PROBE_BYTES);
    let total = 0;
    while (total < buffer.length) {
      const { bytesRead } = await handle.read(buffer, total, buffer.length - total, total);
      if (bytesRead === 0) break;
      total += bytesRead;
    }
    return buffer.subarray(0, total);
  } catch {
    return null;
  } finally {
    if (handle) await handle.close().catch(() => {});
  }
}

/**
 * Ask the OS thumbnailer first (Windows shell / macOS Quick Look): it runs off
 * the main thread and reuses the system thumbnail cache. Linux has no such
 * API, and the OS may have no handler for a format, so fall back to a full
 * decode — synchronous and at full resolution, so the header is probed first
 * and images over `IMAGE_FALLBACK_MAX_PIXELS` are refused rather than decoded.
 */
async function decode(target: string, edge: number): Promise<NativeImage | null> {
  if (process.platform === 'win32' || process.platform === 'darwin') {
    try {
      const thumb = await nativeImage.createThumbnailFromPath(target, { width: edge, height: edge });
      if (!thumb.isEmpty()) return thumb;
    } catch {
      /* no OS thumbnail for this file — decode it ourselves */
    }
  }
  const header = await readHeader(target);
  const size = header ? probeImageDimensions(header) : null;
  if (!size || size.width * size.height > IMAGE_FALLBACK_MAX_PIXELS) return null;
  return nativeImage.createFromPath(target);
}

/** Decode a local image at `edge` and return a data URL scaled to fit. */
export async function decodeImage(target: string, edge: number): Promise<DecodedImage | null> {
  const image = await decode(target, edge);
  if (!image || image.isEmpty()) return null;
  const size = image.getSize();
  if (!size.width || !size.height) return null;
  const longest = Math.max(size.width, size.height);
  const scaled =
    longest > edge
      ? image.resize({
          width: Math.max(1, Math.round((size.width * edge) / longest)),
          height: Math.max(1, Math.round((size.height * edge) / longest))
        })
      : image;
  const out = scaled.getSize();
  return { dataUrl: scaled.toDataURL(), width: out.width, height: out.height };
}

/**
 * Decode a local image via Electron nativeImage and return a small data URL.
 * Returns null when the path is ineligible or cannot be decoded.
 */
export async function readThumbnail(path: unknown, maxEdge = 256): Promise<ThumbnailResult | null> {
  const target = resolveLocalPath(path);
  const edge = Math.max(32, Math.min(512, Math.floor(maxEdge)));
  let info;
  try {
    info = await lstat(target);
  } catch {
    return null;
  }
  if (!info.isFile()) return null;
  if (!isThumbnailCandidate(target, info.size, 'file')) return null;
  if (info.size > THUMBNAIL_MAX_BYTES) return null;
  return decodeImage(target, edge);
}

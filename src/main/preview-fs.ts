import { lstat, open } from 'node:fs/promises';
import { basename } from 'node:path';
import {
  PREVIEW_IMAGE_MAX_BYTES,
  PREVIEW_IMAGE_MAX_EDGE,
  PREVIEW_TEXT_MAX_BYTES,
  previewKindFor,
  type PreviewReason,
  type PreviewResult
} from '../shared/preview.js';
import { resolveLocalPath } from './local-fs.js';
import { decodeImage, type DecodedImage } from './thumbnails.js';

export type PreviewDeps = {
  decodeImage: (target: string, edge: number) => Promise<DecodedImage | null>;
};

const BINARY_SNIFF_BYTES = 8 * 1024;

function unsupported(
  path: string,
  name: string,
  size: number,
  reason: PreviewReason,
  modified?: string
): PreviewResult {
  return { kind: 'unsupported', path, name, size, modified, reason };
}

function errorCode(error: unknown): string | undefined {
  return typeof error === 'object' && error !== null
    ? (error as NodeJS.ErrnoException).code
    : undefined;
}

async function readText(
  target: string,
  name: string,
  size: number,
  modified: string | undefined,
  kind: 'text' | 'markdown' | 'code'
): Promise<PreviewResult> {
  // One byte past the cap is enough to tell truncated from complete.
  const limit = Math.min(size, PREVIEW_TEXT_MAX_BYTES + 1);
  const handle = await open(target, 'r');
  try {
    const buffer = Buffer.alloc(limit);
    // A single pread may return fewer than `limit` bytes (short read), and a
    // short read would otherwise pass as a complete document. Accumulate until
    // the cap or EOF, advancing the position by what we actually got; the
    // truncation flag then follows the bytes read, not the stat size.
    let total = 0;
    while (total < limit) {
      const { bytesRead } = await handle.read(buffer, total, limit - total, total);
      if (bytesRead === 0) break;
      total += bytesRead;
    }
    const bytes = buffer.subarray(0, total);
    if (bytes.subarray(0, BINARY_SNIFF_BYTES).includes(0)) {
      return unsupported(target, name, size, 'binary', modified);
    }
    const text = new TextDecoder('utf-8').decode(bytes.subarray(0, PREVIEW_TEXT_MAX_BYTES));
    return {
      kind,
      path: target,
      name,
      size,
      modified,
      text,
      truncated: total > PREVIEW_TEXT_MAX_BYTES
    };
  } finally {
    await handle.close();
  }
}

/**
 * Classify, validate and read one local file for the preview pane.
 * Invalid paths reject; everything else is reported as an `unsupported` result.
 */
export async function readPreview(
  path: unknown,
  deps: PreviewDeps = { decodeImage }
): Promise<PreviewResult> {
  const target = resolveLocalPath(path);
  const name = basename(target);
  let info;
  try {
    info = await lstat(target);
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return unsupported(target, name, 0, 'not-found');
    throw error;
  }
  const modified = info.mtime.toISOString();
  if (info.isSymbolicLink()) return unsupported(target, name, 0, 'symlink', modified);
  if (info.isDirectory()) return unsupported(target, name, 0, 'folder', modified);
  if (!info.isFile()) return unsupported(target, name, 0, 'unsupported-type', modified);

  const kind = previewKindFor(name, 'file');
  if (kind === 'unsupported') {
    return unsupported(target, name, info.size, 'unsupported-type', modified);
  }
  if (kind === 'image') {
    if (info.size > PREVIEW_IMAGE_MAX_BYTES) {
      return unsupported(target, name, info.size, 'too-large', modified);
    }
    const decoded = await deps.decodeImage(target, PREVIEW_IMAGE_MAX_EDGE);
    if (!decoded) return unsupported(target, name, info.size, 'decode-failed', modified);
    return { kind: 'image', path: target, name, size: info.size, modified, ...decoded };
  }
  return readText(target, name, info.size, modified, kind);
}

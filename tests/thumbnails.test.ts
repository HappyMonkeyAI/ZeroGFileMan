import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { createFromPath, createThumbnailFromPath } = vi.hoisted(() => ({
  createFromPath: vi.fn(),
  createThumbnailFromPath: vi.fn()
}));

vi.mock('electron', () => ({
  nativeImage: { createFromPath, createThumbnailFromPath }
}));

const { decodeImage } = await import('../src/main/thumbnails.js');

type Size = { width: number; height: number };

function fakeImage(size: Size = { width: 10, height: 10 }) {
  const image: {
    isEmpty: () => boolean;
    getSize: () => Size;
    resize: (next: Size) => unknown;
    toDataURL: () => string;
  } = {
    isEmpty: () => false,
    getSize: () => size,
    resize: (next: Size) => fakeImage(next),
    toDataURL: () => 'data:image/png;base64,AAAA'
  };
  return image;
}

/** PNG signature plus IHDR width/height; enough for the header probe. */
function pngHeader(width: number, height: number): Buffer {
  const bytes = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(bytes, 0);
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  return bytes;
}

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'zerog-thumbs-'));
  // The OS thumbnailer has no result here, so the fallback decode path runs.
  createThumbnailFromPath.mockResolvedValue({ isEmpty: () => true });
  createFromPath.mockReset();
  createFromPath.mockReturnValue(fakeImage());
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('decodeImage', () => {
  it('decodes a small image through the fallback path', async () => {
    const file = join(root, 'small.png');
    writeFileSync(file, pngHeader(10, 10));
    const result = await decodeImage(file, 64);
    expect(result).toMatchObject({ dataUrl: 'data:image/png;base64,AAAA', width: 10, height: 10 });
    expect(createFromPath).toHaveBeenCalledTimes(1);
    expect(createFromPath).toHaveBeenCalledWith(file);
  });

  it('refuses to decode an image over the fallback pixel bound', async () => {
    const file = join(root, 'huge.png');
    writeFileSync(file, pngHeader(20_000, 20_000));
    expect(await decodeImage(file, 4096)).toBeNull();
    expect(createFromPath).not.toHaveBeenCalled();
  });

  it('refuses to decode a file whose header is unreadable', async () => {
    const file = join(root, 'blob.png');
    writeFileSync(file, Buffer.alloc(4096));
    expect(await decodeImage(file, 64)).toBeNull();
    expect(createFromPath).not.toHaveBeenCalled();
  });

  it('refuses to decode a file that cannot be read', async () => {
    expect(await decodeImage(join(root, 'missing.png'), 64)).toBeNull();
    expect(createFromPath).not.toHaveBeenCalled();
  });
});

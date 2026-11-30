import { mkdtempSync, mkdirSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PREVIEW_IMAGE_MAX_BYTES, PREVIEW_TEXT_MAX_BYTES } from '../src/shared/preview.js';

vi.mock('electron', () => ({
  nativeImage: {
    createFromPath: () => null,
    createThumbnailFromPath: async () => null
  }
}));

const { readPreview } = await import('../src/main/preview-fs.js');

const fakeImage = async () => ({ dataUrl: 'data:image/png;base64,AA', width: 10, height: 10 });
const noImage = async () => null;
const deps = { decodeImage: fakeImage };

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'zerog-preview-'));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('readPreview', () => {
  it('returns UTF-8 text and strips a byte-order mark', async () => {
    const file = join(root, 'note.md');
    writeFileSync(file, '\uFEFF# Title\n\nBody');
    const result = await readPreview(file, deps);
    expect(result.kind).toBe('markdown');
    if (result.kind !== 'markdown') throw new Error('unreachable');
    expect(result.text).toBe('# Title\n\nBody');
    expect(result.truncated).toBe(false);
    expect(result.size).toBe(Buffer.byteLength('\uFEFF# Title\n\nBody'));
  });

  it('truncates text at the cap and reports it', async () => {
    const file = join(root, 'big.txt');
    writeFileSync(file, Buffer.alloc(PREVIEW_TEXT_MAX_BYTES + 10, 0x61));
    const result = await readPreview(file, deps);
    if (result.kind !== 'text') throw new Error('expected text');
    expect(result.truncated).toBe(true);
    expect(result.text.length).toBe(PREVIEW_TEXT_MAX_BYTES);
  });

  it('reads a file exactly at the cap without reporting truncation', async () => {
    const file = join(root, 'exact.txt');
    writeFileSync(file, Buffer.alloc(PREVIEW_TEXT_MAX_BYTES, 0x61));
    const result = await readPreview(file, deps);
    if (result.kind !== 'text') throw new Error('expected text');
    expect(result.truncated).toBe(false);
    expect(result.text.length).toBe(PREVIEW_TEXT_MAX_BYTES);
  });

  it('refuses binary content', async () => {
    const file = join(root, 'blob.log');
    writeFileSync(file, Buffer.from([0x41, 0x00, 0x42]));
    const result = await readPreview(file, deps);
    expect(result).toMatchObject({ kind: 'unsupported', reason: 'binary' });
  });

  it('reads source code without truncation', async () => {
    const file = join(root, 'main.ts');
    writeFileSync(file, 'export const answer = 42;\n');
    const result = await readPreview(file, deps);
    expect(result).toMatchObject({ kind: 'code', truncated: false });
  });

  it('reports a missing file instead of rejecting', async () => {
    const result = await readPreview(join(root, 'gone.txt'), deps);
    expect(result).toMatchObject({ kind: 'unsupported', reason: 'not-found' });
  });

  it('reports folders', async () => {
    const dir = join(root, 'folder');
    mkdirSync(dir);
    const result = await readPreview(dir, deps);
    expect(result).toMatchObject({ kind: 'unsupported', reason: 'folder' });
  });

  it('rejects relative paths', async () => {
    await expect(readPreview('relative.txt', deps)).rejects.toThrow(/absolute/i);
  });

  it('decodes images through the injected decoder', async () => {
    const file = join(root, 'photo.png');
    writeFileSync(file, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    const result = await readPreview(file, deps);
    expect(result).toMatchObject({
      kind: 'image',
      dataUrl: 'data:image/png;base64,AA',
      width: 10,
      height: 10
    });
  });

  it('refuses images over the byte cap before decoding', async () => {
    const file = join(root, 'huge.png');
    writeFileSync(file, '');
    truncateSync(file, PREVIEW_IMAGE_MAX_BYTES + 1);
    const result = await readPreview(file, { decodeImage: noImage });
    expect(result).toMatchObject({ kind: 'unsupported', reason: 'too-large' });
  });

  it('reports failed decodes', async () => {
    const file = join(root, 'broken.gif');
    writeFileSync(file, Buffer.from([0x47, 0x49, 0x46]));
    const result = await readPreview(file, { decodeImage: noImage });
    expect(result).toMatchObject({ kind: 'unsupported', reason: 'decode-failed' });
  });

  it('reports unsupported types', async () => {
    const file = join(root, 'data.zip');
    writeFileSync(file, 'PK');
    const result = await readPreview(file, deps);
    expect(result).toMatchObject({ kind: 'unsupported', reason: 'unsupported-type' });
  });

  it.runIf(process.platform !== 'win32')('refuses symlinks', async () => {
    const target = join(root, 'real.txt');
    writeFileSync(target, 'x');
    const link = join(root, 'link.txt');
    (await import('node:fs')).symlinkSync(target, link);
    const result = await readPreview(link, deps);
    expect(result).toMatchObject({ kind: 'unsupported', reason: 'symlink' });
  });
});

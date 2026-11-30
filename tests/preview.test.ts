import { describe, expect, it } from 'vitest';
import {
  PREVIEW_IMAGE_MAX_BYTES,
  PREVIEW_IMAGE_MAX_EDGE,
  PREVIEW_TEXT_MAX_BYTES,
  previewKindFor
} from '../src/shared/preview.js';

describe('previewKindFor', () => {
  it('classifies every allowed extension, case-insensitively', () => {
    for (const name of ['a.jpg', 'b.JPEG', 'c.Png', 'd.gif', 'e.webp', 'f.bmp', 'g.ico']) {
      expect(previewKindFor(name, 'file')).toBe('image');
    }
    for (const name of ['notes.md', 'GUIDE.Markdown']) {
      expect(previewKindFor(name, 'file')).toBe('markdown');
    }
    for (const name of ['a.txt', 'b.log', 'c.CSV']) {
      expect(previewKindFor(name, 'file')).toBe('text');
    }
    for (const name of ['a.ts', 'b.TSX', 'c json.json', 'styles.css', 'main.py', 'run.SH', 'x.yaml', 'qa.htm']) {
      expect(previewKindFor(name, 'file')).toBe('code');
    }
  });

  it('recognises well-known extension-less names', () => {
    for (const name of ['LICENSE', 'readme', 'CHANGELOG', '.gitignore', '.editorconfig', 'NOTICE']) {
      expect(previewKindFor(name, 'file')).toBe('text');
    }
    for (const name of ['Dockerfile', 'Makefile']) {
      expect(previewKindFor(name, 'file')).toBe('code');
    }
  });

  it('refuses unknown types and non-files', () => {
    expect(previewKindFor('archive.zip', 'file')).toBe('unsupported');
    expect(previewKindFor('drawing.svg', 'file')).toBe('unsupported');
    expect(previewKindFor('photo.jpg', 'directory')).toBe('unsupported');
    expect(previewKindFor('photo.jpg', 'symlink')).toBe('unsupported');
  });

  it('classifies by extension only, regardless of size', () => {
    expect(previewKindFor('huge.png', 'file')).toBe('image');
    expect(previewKindFor('empty.txt', 'file')).toBe('text');
  });

  it('exposes the byte and pixel caps', () => {
    expect(PREVIEW_IMAGE_MAX_BYTES).toBe(32 * 1024 * 1024);
    expect(PREVIEW_IMAGE_MAX_EDGE).toBe(4096);
    expect(PREVIEW_TEXT_MAX_BYTES).toBe(1024 * 1024);
  });
});

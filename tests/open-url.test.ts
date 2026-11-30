import { describe, expect, it } from 'vitest';
import { safeExternalUrl } from '../src/shared/open-url.js';

describe('safeExternalUrl', () => {
  it('accepts absolute http and https links', () => {
    expect(safeExternalUrl('https://example.com/a?b=1')).toBe('https://example.com/a?b=1');
    expect(safeExternalUrl('http://localhost:8080/')).toBe('http://localhost:8080/');
  });

  it('rejects other schemes and credentials', () => {
    expect(safeExternalUrl('javascript:alert(1)')).toBeNull();
    expect(safeExternalUrl('file:///C:/Windows/win.ini')).toBeNull();
    expect(safeExternalUrl('data:text/html,hi')).toBeNull();
    expect(safeExternalUrl('https://user:pass@example.com/')).toBeNull();
  });

  it('rejects junk values', () => {
    expect(safeExternalUrl(null)).toBeNull();
    expect(safeExternalUrl(42)).toBeNull();
    expect(safeExternalUrl('')).toBeNull();
    expect(safeExternalUrl('not a url')).toBeNull();
    expect(safeExternalUrl(`https://example.com/${'a'.repeat(2048)}`)).toBeNull();
  });
});

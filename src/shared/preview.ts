/** Read-only preview classification and the payload main returns for a pane. */

import { fileExtension } from './listing-view.js';

export type PreviewKind = 'image' | 'text' | 'markdown' | 'code' | 'unsupported';

export type PreviewReason =
  | 'folder'
  | 'symlink'
  | 'not-found'
  | 'too-large'
  | 'binary'
  | 'decode-failed'
  | 'unsupported-type';

export type PreviewTarget = {
  path: string;
  name: string;
  size: number;
  modified?: string;
};

type PreviewBase = {
  path: string;
  name: string;
  size: number;
  modified?: string;
};

export type PreviewResult =
  | (PreviewBase & { kind: 'image'; dataUrl: string; width: number; height: number })
  | (PreviewBase & { kind: 'text' | 'markdown' | 'code'; text: string; truncated: boolean })
  | (PreviewBase & { kind: 'unsupported'; reason: PreviewReason });

/** Decode caps live in main; the classifier is extension-only. */
export const PREVIEW_IMAGE_MAX_BYTES = 32 * 1024 * 1024;
export const PREVIEW_IMAGE_MAX_EDGE = 4096;
export const PREVIEW_TEXT_MAX_BYTES = 1024 * 1024;

const IMAGE_EXTENSIONS = new Set(['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'ico']);
const MARKDOWN_EXTENSIONS = new Set(['md', 'markdown']);
const TEXT_EXTENSIONS = new Set(['txt', 'log', 'csv']);
const CODE_EXTENSIONS = new Set([
  'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'json', 'jsonc', 'css', 'scss', 'sass', 'less',
  'html', 'htm', 'xml', 'yml', 'yaml', 'toml', 'ini', 'cfg', 'conf', 'py', 'rb', 'php',
  'go', 'rs', 'java', 'kt', 'c', 'h', 'cpp', 'hpp', 'cs', 'swift', 'sql', 'sh', 'bash',
  'zsh', 'ps1', 'bat', 'cmd', 'vue', 'svelte', 'graphql', 'gql'
]);
const TEXT_NAMES = new Set([
  'license', 'licence', 'readme', 'changelog', 'copying', 'notice', '.gitignore',
  '.editorconfig'
]);
const CODE_NAMES = new Set(['dockerfile', 'makefile']);

export function previewKindFor(
  name: string,
  kind: 'file' | 'directory' | 'symlink'
): PreviewKind {
  if (kind !== 'file') return 'unsupported';
  const base = (name.split(/[/\\]/).pop() ?? name).toLowerCase();
  const ext = fileExtension(base);
  if (IMAGE_EXTENSIONS.has(ext)) return 'image';
  if (MARKDOWN_EXTENSIONS.has(ext)) return 'markdown';
  if (TEXT_EXTENSIONS.has(ext)) return 'text';
  if (CODE_EXTENSIONS.has(ext)) return 'code';
  if (TEXT_NAMES.has(base)) return 'text';
  if (CODE_NAMES.has(base)) return 'code';
  return 'unsupported';
}

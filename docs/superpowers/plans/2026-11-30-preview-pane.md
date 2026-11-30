# Closable Right Slot and File Preview Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let the user close and reopen the right workspace slot, and fill it with a read-only preview of the selected file (images, text, Markdown, source code).

**Architecture:** The right slot becomes `browse | preview | closed` in the persisted workspace layout; `FilePane` stays listing-only and a new `PreviewPane` renders previews. All reads go through one bounded main-process channel (`fs:preview`) that classifies, validates and caps them, returning a discriminated payload. Cross-pane operations are disabled whenever the peer is not a listing.

**Tech Stack:** Electron 43, React 19, TypeScript (NodeNext, strict), Vite, Vitest, react-markdown + remark-gfm (renderer only).

**Spec:** `docs/superpowers/specs/2026-11-30-preview-pane-design.md`

## Global Constraints

- TypeScript `strict` with `module: NodeNext` — every relative import ends in `.js` (`.tsx` files import `./thing.js`).
- Renderer never imports `node:fs`; all file access goes through `window.fileman` IPC.
- Every path passed to main goes through `resolveLocalPath` (absolute only).
- Caps, enforced only in main: image `32 * 1024 * 1024` bytes, `4096` px decode edge; text `1024 * 1024` bytes (truncate, never reject).
- Preview is read-only; HTML/XML render as source text, never as markup.
- No new main-process dependencies; renderer gains only `react-markdown` and `remark-gfm`.
- Verification gate per task: `npm run typecheck` and `npx vitest run <file>`; full gate in Task 7: `npm run ci` (`typecheck && test && build`).
- Commit style: conventional commits, one commit per task.

---

### Task 1: Right-slot layout state and preview-path persistence

**Files:**
- Modify: `src/shared/pane-layout.ts`
- Modify: `src/renderer/layout-prefs.ts`
- Test: `tests/pane-layout.test.ts` (full replacement below)

**Interfaces:**
- Consumes: nothing new.
- Produces:
  - `type RightSlot = 'browse' | 'preview' | 'closed'`
  - `WorkspaceLayoutState.rightSlot: RightSlot` (required)
  - `isRightSlot(value: unknown): value is RightSlot`
  - `setRightSlot(state: WorkspaceLayoutState, slot: RightSlot): WorkspaceLayoutState`
  - `otherPaneIsListing(active: PaneSide, rightSlot: RightSlot): boolean`
  - `loadStoredPreviewPath(): string | null`, `storeStoredPreviewPath(path: string | null): void`

- [ ] **Step 1: Replace the layout test file with the failing expectations**

Replace `tests/pane-layout.test.ts` entirely:

```ts
import { describe, expect, it } from 'vitest';
import {
  clampSplitRatio,
  otherPaneIsListing,
  parseWorkspaceLayoutState,
  setLayout,
  setRightSlot,
  toggleMaximize,
  workspaceGridTemplate
} from '../src/shared/pane-layout.js';

describe('pane-layout', () => {
  it('clamps ratios and parses defaults', () => {
    expect(clampSplitRatio(0.05)).toBe(0.2);
    expect(clampSplitRatio(0.95)).toBe(0.8);
    expect(parseWorkspaceLayoutState(null)).toEqual({
      layout: 'split-v',
      maximized: null,
      ratio: 0.5,
      rightSlot: 'browse'
    });
  });

  it('normalises the right-slot value and clears maximize when closed', () => {
    expect(parseWorkspaceLayoutState({ rightSlot: 'preview' }).rightSlot).toBe('preview');
    expect(parseWorkspaceLayoutState({ rightSlot: 'nonsense' }).rightSlot).toBe('browse');
    expect(parseWorkspaceLayoutState({ rightSlot: 'closed', maximized: 'right' })).toEqual({
      layout: 'split-v',
      maximized: null,
      ratio: 0.5,
      rightSlot: 'closed'
    });
  });

  it('builds grid templates for vertical and horizontal splits', () => {
    expect(
      workspaceGridTemplate({ layout: 'split-v', maximized: null, ratio: 0.4, rightSlot: 'browse' })
    ).toEqual({
      columns: '40.00% 6px 60.00%',
      rows: '1fr'
    });
    expect(
      workspaceGridTemplate({ layout: 'split-h', maximized: null, ratio: 0.5, rightSlot: 'browse' })
    ).toEqual({
      columns: '1fr',
      rows: '50.00% 6px 50.00%'
    });
    expect(
      workspaceGridTemplate({ layout: 'split-v', maximized: 'left', ratio: 0.5, rightSlot: 'browse' })
    ).toEqual({
      columns: '1fr',
      rows: '1fr'
    });
  });

  it('collapses to a single cell when the right slot is closed', () => {
    expect(
      workspaceGridTemplate({ layout: 'split-v', maximized: null, ratio: 0.4, rightSlot: 'closed' })
    ).toEqual({ columns: '1fr', rows: '1fr' });
    expect(
      workspaceGridTemplate({ layout: 'split-h', maximized: null, ratio: 0.4, rightSlot: 'closed' })
    ).toEqual({ columns: '1fr', rows: '1fr' });
  });

  it('toggles maximize and clears it when changing layout', () => {
    const base = { layout: 'split-v' as const, maximized: null, ratio: 0.5, rightSlot: 'browse' as const };
    const maxed = toggleMaximize(base, 'right');
    expect(maxed.maximized).toBe('right');
    expect(toggleMaximize(maxed, 'right').maximized).toBeNull();
    expect(setLayout(maxed, 'split-h')).toEqual({
      layout: 'split-h',
      maximized: null,
      ratio: 0.5,
      rightSlot: 'browse'
    });
  });

  it('closing the right slot clears maximize and ignores later toggles', () => {
    const maxed = { layout: 'split-v' as const, maximized: 'right' as const, ratio: 0.5, rightSlot: 'browse' as const };
    const closed = setRightSlot(maxed, 'closed');
    expect(closed.rightSlot).toBe('closed');
    expect(closed.maximized).toBeNull();
    expect(toggleMaximize(closed, 'right').maximized).toBeNull();
  });

  it('knows when the opposing pane is a listing', () => {
    expect(otherPaneIsListing('left', 'browse')).toBe(true);
    expect(otherPaneIsListing('left', 'preview')).toBe(false);
    expect(otherPaneIsListing('left', 'closed')).toBe(false);
    expect(otherPaneIsListing('right', 'browse')).toBe(true);
    expect(otherPaneIsListing('right', 'preview')).toBe(true);
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/pane-layout.test.ts`
Expected: FAIL — `otherPaneIsListing` and `setRightSlot` are not exported; `parseWorkspaceLayoutState` results lack `rightSlot`.

- [ ] **Step 3: Implement the layout changes**

In `src/shared/pane-layout.ts`, replace the type block and parse/grid/transition functions with:

```ts
export type WorkspaceLayout = 'split-v' | 'split-h';

export type PaneSide = 'left' | 'right';

/** What the right workspace slot shows. */
export type RightSlot = 'browse' | 'preview' | 'closed';

export type WorkspaceLayoutState = {
  layout: WorkspaceLayout;
  /** Which pane fills the workspace, if any. */
  maximized: PaneSide | null;
  /** Fraction for the first pane along the split axis (0.2–0.8). */
  ratio: number;
  rightSlot: RightSlot;
};

export const DEFAULT_SPLIT_RATIO = 0.5;
export const SPLIT_RATIO_MIN = 0.2;
export const SPLIT_RATIO_MAX = 0.8;

export const LAYOUT_LABELS: Record<WorkspaceLayout, string> = {
  'split-v': 'Side by side',
  'split-h': 'Stacked'
};

export function isWorkspaceLayout(value: unknown): value is WorkspaceLayout {
  return value === 'split-v' || value === 'split-h';
}

export function isPaneSide(value: unknown): value is PaneSide {
  return value === 'left' || value === 'right';
}

export function isRightSlot(value: unknown): value is RightSlot {
  return value === 'browse' || value === 'preview' || value === 'closed';
}

export function clampSplitRatio(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_SPLIT_RATIO;
  return Math.min(SPLIT_RATIO_MAX, Math.max(SPLIT_RATIO_MIN, value));
}

export function parseWorkspaceLayoutState(raw: unknown): WorkspaceLayoutState {
  if (!raw || typeof raw !== 'object') {
    return { layout: 'split-v', maximized: null, ratio: DEFAULT_SPLIT_RATIO, rightSlot: 'browse' };
  }
  const source = raw as Partial<WorkspaceLayoutState>;
  const rightSlot = isRightSlot(source.rightSlot) ? source.rightSlot : 'browse';
  return {
    layout: isWorkspaceLayout(source.layout) ? source.layout : 'split-v',
    maximized:
      rightSlot === 'closed' ? null : isPaneSide(source.maximized) ? source.maximized : null,
    ratio: clampSplitRatio(typeof source.ratio === 'number' ? source.ratio : DEFAULT_SPLIT_RATIO),
    rightSlot
  };
}

/** CSS grid template for the workspace (pane | gutter | pane), or single when maximized/closed. */
export function workspaceGridTemplate(state: WorkspaceLayoutState): {
  columns: string;
  rows: string;
} {
  if (state.maximized || state.rightSlot === 'closed') {
    return { columns: '1fr', rows: '1fr' };
  }
  const a = `${(state.ratio * 100).toFixed(2)}%`;
  const b = `${((1 - state.ratio) * 100).toFixed(2)}%`;
  if (state.layout === 'split-h') {
    return { columns: '1fr', rows: `${a} 6px ${b}` };
  }
  return { columns: `${a} 6px ${b}`, rows: '1fr' };
}

export function toggleMaximize(
  state: WorkspaceLayoutState,
  side: PaneSide
): WorkspaceLayoutState {
  if (state.rightSlot === 'closed') return { ...state, maximized: null };
  return {
    ...state,
    maximized: state.maximized === side ? null : side
  };
}

export function setLayout(
  state: WorkspaceLayoutState,
  layout: WorkspaceLayout
): WorkspaceLayoutState {
  return { ...state, layout, maximized: null };
}

export function setRightSlot(
  state: WorkspaceLayoutState,
  slot: RightSlot
): WorkspaceLayoutState {
  return { ...state, rightSlot: slot, maximized: slot === 'closed' ? null : state.maximized };
}

/** May the active pane copy/move into the other pane? Only when the other is a listing. */
export function otherPaneIsListing(active: PaneSide, rightSlot: RightSlot): boolean {
  return active === 'left' ? rightSlot === 'browse' : true;
}
```

- [ ] **Step 4: Add preview-path persistence to `src/renderer/layout-prefs.ts`**

Append after the existing exports:

```ts
const PREVIEW_PATH_KEY = 'zerogfileman.preview-path';

export function loadStoredPreviewPath(): string | null {
  try {
    const raw = localStorage.getItem(PREVIEW_PATH_KEY);
    return raw && raw.length <= 4096 ? raw : null;
  } catch {
    return null;
  }
}

export function storeStoredPreviewPath(path: string | null): void {
  try {
    if (path) localStorage.setItem(PREVIEW_PATH_KEY, path);
    else localStorage.removeItem(PREVIEW_PATH_KEY);
  } catch {
    /* ignore */
  }
}
```

- [ ] **Step 5: Run the tests and typecheck**

Run: `npx vitest run tests/pane-layout.test.ts && npm run typecheck`
Expected: PASS. If typecheck flags other `WorkspaceLayoutState` literals, they will be only inside `tests/` (not compiled) — none should exist in `src/`.

- [ ] **Step 6: Commit**

```bash
git add src/shared/pane-layout.ts src/renderer/layout-prefs.ts tests/pane-layout.test.ts
git commit -m "feat(layout): add right-slot modes and collapsed grid"
```

---

### Task 2: Preview classifier and shared result types

**Files:**
- Create: `src/shared/preview.ts`
- Test: `tests/preview.test.ts`
- Modify: `docs/superpowers/specs/2026-11-30-preview-pane-design.md` (§4.1 signature)

**Interfaces:**
- Consumes: `fileExtension` from `src/shared/listing-view.ts`.
- Produces:
  - `type PreviewKind = 'image' | 'text' | 'markdown' | 'code' | 'unsupported'`
  - `type PreviewReason = 'folder' | 'symlink' | 'not-found' | 'too-large' | 'binary' | 'decode-failed' | 'unsupported-type'`
  - `type PreviewTarget = { path: string; name: string; size: number; modified?: string }`
  - `type PreviewResult` (discriminated union used by IPC, see Task 4)
  - `previewKindFor(name: string, kind: 'file' | 'directory' | 'symlink'): PreviewKind`
  - `PREVIEW_IMAGE_MAX_BYTES`, `PREVIEW_IMAGE_MAX_EDGE`, `PREVIEW_TEXT_MAX_BYTES`

- [ ] **Step 1: Write the failing test**

Create `tests/preview.test.ts`:

```ts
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
```

- [ ] **Step 2: Run it to verify it fails**

Run: `npx vitest run tests/preview.test.ts`
Expected: FAIL — cannot resolve `../src/shared/preview.js`.

- [ ] **Step 3: Create `src/shared/preview.ts`**

```ts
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
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run tests/preview.test.ts`
Expected: PASS (5 tests).

- [ ] **Step 5: Bring the spec in line with the implemented signature**

The spec used a `size` parameter that the implementation does not take (classification is extension-only). Make two edits in `docs/superpowers/specs/2026-11-30-preview-pane-design.md`.

Replace the §4.1 signature block:

```ts
export function previewKindFor(
  name: string,
  size: number,
  kind: 'file' | 'directory' | 'symlink'
): PreviewKind;
```

with:

```ts
export function previewKindFor(
  name: string,
  kind: 'file' | 'directory' | 'symlink'
): PreviewKind;
```

And in the read-path list (§4.2), change:

```markdown
3. Classify with `previewKindFor(name, size, 'file')`.
```

to:

```markdown
3. Classify with `previewKindFor(name, 'file')`.
```

Leave every other sentence as-is (the empty-file note at §4.1 still holds).

- [ ] **Step 6: Commit**

```bash
git add src/shared/preview.ts tests/preview.test.ts docs/superpowers/specs/2026-11-30-preview-pane-design.md
git commit -m "feat(preview): file-type classifier and preview payload types"
```

---

### Task 3: Bounded preview reader in main (text, images, unsupported)

**Files:**
- Modify: `src/main/thumbnails.ts` (extract `decodeImage`)
- Create: `src/main/preview-fs.ts`
- Test: `tests/preview-fs.test.ts`

**Interfaces:**
- Consumes: `resolveLocalPath` (`src/main/local-fs.ts`), `previewKindFor` + caps + `PreviewResult` (Task 2).
- Produces:
  - `type DecodedImage = { dataUrl: string; width: number; height: number }` (exported from `thumbnails.ts`)
  - `decodeImage(target: string, edge: number): Promise<DecodedImage | null>`
  - `type PreviewDeps = { decodeImage: (target: string, edge: number) => Promise<DecodedImage | null> }`
  - `readPreview(path: unknown, deps?: PreviewDeps): Promise<PreviewResult>`

- [ ] **Step 1: Write the failing test**

Create `tests/preview-fs.test.ts`:

```ts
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
```

- [ ] **Step 2: Run it to verify it fails**

Run: `npx vitest run tests/preview-fs.test.ts`
Expected: FAIL — cannot resolve `../src/main/preview-fs.js`.

- [ ] **Step 3: Refactor `src/main/thumbnails.ts`**

Replace the whole file with (behaviour for `readThumbnail` is unchanged: same 32–512 clamp, same eligibility checks):

```ts
import { lstat } from 'node:fs/promises';
import { nativeImage, type NativeImage } from 'electron';
import { isThumbnailCandidate, THUMBNAIL_MAX_BYTES } from '../shared/listing-view.js';
import { resolveLocalPath } from './local-fs.js';

export type ThumbnailResult = {
  dataUrl: string;
  width: number;
  height: number;
};

export type DecodedImage = ThumbnailResult;

/**
 * Ask the OS thumbnailer first (Windows shell / macOS Quick Look): it runs off
 * the main thread and reuses the system thumbnail cache. Linux has no such
 * API, and the OS may have no handler for a format, so fall back to a full
 * decode — synchronous, but bounded by the caller's size cap.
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
```

- [ ] **Step 4: Create `src/main/preview-fs.ts`**

```ts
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
  const limit = Math.min(size, PREVIEW_TEXT_MAX_BYTES);
  const handle = await open(target, 'r');
  try {
    const buffer = Buffer.alloc(limit);
    const { bytesRead } = await handle.read(buffer, 0, limit, 0);
    const bytes = buffer.subarray(0, bytesRead);
    if (bytes.subarray(0, BINARY_SNIFF_BYTES).includes(0)) {
      return unsupported(target, name, size, 'binary', modified);
    }
    const text = new TextDecoder('utf-8').decode(bytes);
    return {
      kind,
      path: target,
      name,
      size,
      modified,
      text,
      truncated: size > PREVIEW_TEXT_MAX_BYTES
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
```

- [ ] **Step 5: Run the test to verify it passes**

Run: `npx vitest run tests/preview-fs.test.ts && npm run typecheck`
Expected: PASS (12 tests, one skipped on Windows for symlinks).

- [ ] **Step 6: Commit**

```bash
git add src/main/thumbnails.ts src/main/preview-fs.ts tests/preview-fs.test.ts
git commit -m "feat(preview): bounded main-process preview reader"
```

---

### Task 4: URL helper and IPC wiring

**Files:**
- Create: `src/shared/open-url.ts`
- Test: `tests/open-url.test.ts`
- Modify: `src/main/main.ts`
- Modify: `src/main/preload.cjs`
- Modify: `src/shared/types.ts`

**Interfaces:**
- Consumes: `readPreview` (Task 3), `PreviewResult` (Task 2).
- Produces:
  - `safeExternalUrl(value: unknown): string | null`
  - `FileManApi.previewFile(path: string): Promise<PreviewResult>`
  - `FileManApi.openExternalUrl(url: string): Promise<void>`
  - IPC channels `fs:preview`, `shell:openUrl`
  - `types.ts` re-exports `PreviewKind`, `PreviewResult`, `PreviewTarget`

- [ ] **Step 1: Write the failing URL test**

Create `tests/open-url.test.ts`:

```ts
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
```

- [ ] **Step 2: Run it to verify it fails**

Run: `npx vitest run tests/open-url.test.ts`
Expected: FAIL — cannot resolve `../src/shared/open-url.js`.

- [ ] **Step 3: Create `src/shared/open-url.ts`**

```ts
/** Only absolute web links may be handed to the system browser. */
export function safeExternalUrl(value: unknown): string | null {
  if (typeof value !== 'string' || !value || value.length > 2048) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (url.username || url.password) return null;
  return url.href;
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run tests/open-url.test.ts`
Expected: PASS (3 tests).

- [ ] **Step 5: Wire main.ts**

Add imports near the existing `local-fs` import block in `src/main/main.ts`:

```ts
import { readPreview } from './preview-fs.js';
import { safeExternalUrl } from '../shared/open-url.js';
```

Add handlers next to `handle('fs:thumbnail', …)`:

```ts
handle('fs:preview', (_e, path: unknown) => readPreview(path));
```

Add next to the `shell:` handlers:

```ts
handle('shell:openUrl', async (_e, url: unknown) => {
  const safe = safeExternalUrl(url);
  if (!safe) throw new Error('Only web links can be opened.');
  await shell.openExternal(safe);
});
```

- [ ] **Step 6: Wire preload.cjs**

In the exposed object in `src/main/preload.cjs`, after `readThumbnail`:

```js
previewFile: (path) => ipcRenderer.invoke('fs:preview', path),
```

and after `showItemInFolder`:

```js
openExternalUrl: (url) => ipcRenderer.invoke('shell:openUrl', url),
```

- [ ] **Step 7: Extend `src/shared/types.ts`**

Add to the imports/re-exports at the top:

```ts
import type { PreviewKind, PreviewResult, PreviewTarget } from './preview.js';
export type { PreviewKind, PreviewResult, PreviewTarget };
```

Add to `FileManApi`, after `readThumbnail`:

```ts
  /** Bounded, read-only preview payload (image / text / unsupported). */
  previewFile(path: string): Promise<PreviewResult>;
```

and after `showItemInFolder`:

```ts
  /** Open an http(s) link from previewed Markdown in the system browser. */
  openExternalUrl(url: string): Promise<void>;
```

- [ ] **Step 8: Typecheck and run the unit tests**

Run: `npm run typecheck && npx vitest run tests/open-url.test.ts`
Expected: PASS.

- [ ] **Step 9: Commit**

```bash
git add src/shared/open-url.ts tests/open-url.test.ts src/main/main.ts src/main/preload.cjs src/shared/types.ts
git commit -m "feat(preview): expose preview and web-link IPC"
```

---

### Task 5: PreviewPane component and styles

**Files:**
- Create: `src/renderer/preview-pane.tsx`
- Modify: `src/renderer/styles.css` (append at end of the Panes section)
- Modify: `package.json`, `package-lock.json` (via npm install)

**Interfaces:**
- Consumes: `window.fileman.previewFile`, `openExternalUrl` (Task 4); `PreviewTarget`, `PreviewReason`, `PreviewResult` (Task 2); `formatSize`, `formatModified`, `baseName` from `src/shared/files.ts`; `describeError` from `src/shared/file-op.ts`; `Icon` from `./icons.js`.
- Produces: `PreviewPane` React component with props
  `{ target: PreviewTarget | null; active: boolean; onActivate(): void; onOpen(path: string): void; onBrowseFolder(path: string): void; onClose(): void }`

- [ ] **Step 1: Install the Markdown renderer**

Run: `npm install react-markdown remark-gfm`
Expected: both appear under `dependencies`; no other packages change except their transitive ESM deps.

- [ ] **Step 2: Create `src/renderer/preview-pane.tsx`**

```tsx
import { useEffect, useRef, useState, type ReactNode } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { PreviewReason, PreviewResult, PreviewTarget } from '../shared/preview.js';
import { formatModified, formatSize } from '../shared/files.js';
import { describeError } from '../shared/file-op.js';
import { Icon } from './icons.js';

const REASONS: Record<PreviewReason, string> = {
  folder: 'Folders have no preview.',
  symlink: 'Symbolic links are not previewed.',
  'not-found': 'This file no longer exists.',
  'too-large': 'This image is too large to preview.',
  binary: 'This file looks binary, not text.',
  'decode-failed': 'This image could not be decoded.',
  'unsupported-type': 'No preview for this file type.'
};

function sizeLabel(size: number, name: string): string {
  return formatSize({ name, kind: 'file', size });
}

function kindLabel(result: PreviewResult | null): string {
  if (!result) return 'File';
  if (result.kind === 'unsupported') return 'No preview';
  if (result.kind === 'image') return 'Image';
  if (result.kind === 'markdown') return 'Markdown';
  if (result.kind === 'code') return 'Source';
  return 'Text';
}

export function PreviewPane(props: {
  target: PreviewTarget | null;
  active: boolean;
  onActivate: () => void;
  onOpen: (path: string) => void;
  onBrowseFolder: (path: string) => void;
  onClose: () => void;
}) {
  const { target, active, onActivate, onOpen, onBrowseFolder, onClose } = props;
  const [result, setResult] = useState<PreviewResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const seq = useRef(0);

  useEffect(() => {
    if (!target) {
      setResult(null);
      setError(null);
      setLoading(false);
      return;
    }
    const current = ++seq.current;
    setLoading(true);
    setError(null);
    void window.fileman
      .previewFile(target.path)
      .then((next) => {
        if (current !== seq.current) return;
        setResult(next);
        setLoading(false);
      })
      .catch((reason: unknown) => {
        if (current !== seq.current) return;
        setResult(null);
        setError(describeError(reason));
        setLoading(false);
      });
  }, [target, attempt]);

  const name = result?.name ?? target?.name ?? '';
  const size = result?.size ?? target?.size ?? 0;
  const modified = result?.modified ?? target?.modified;

  let body: ReactNode;
  if (!target) {
    body = <div className="preview-empty">Select a file to preview.</div>;
  } else if (loading) {
    body = <div className="preview-empty">Loading…</div>;
  } else if (error) {
    body = (
      <div className="preview-error">
        <p>{error}</p>
        <button type="button" className="pill" onClick={() => setAttempt((n) => n + 1)}>
          Retry
        </button>
      </div>
    );
  } else if (!result) {
    body = <div className="preview-empty">No preview.</div>;
  } else if (result.kind === 'unsupported') {
    body = (
      <div className="preview-error">
        <p>{REASONS[result.reason]}</p>
        {result.reason !== 'folder' && result.reason !== 'not-found' ? (
          <button type="button" className="pill" onClick={() => onOpen(result.path)}>
            Open
          </button>
        ) : null}
      </div>
    );
  } else if (result.kind === 'image') {
    body = (
      <div className="preview-image-wrap">
        <img src={result.dataUrl} alt={result.name} draggable={false} />
      </div>
    );
  } else {
    const banner = result.truncated ? (
      <div className="preview-banner">
        Showing the first 1 MiB of {sizeLabel(result.size, result.name)}.
      </div>
    ) : null;
    body =
      result.kind === 'markdown' ? (
        <div className="preview-markdown">
          {banner}
          <ReactMarkdown
            remarkPlugins={[remarkGfm]}
            components={{
              a: ({ href, children }) =>
                href && /^https?:\/\//i.test(href) ? (
                  <a
                    href={href}
                    rel="noreferrer"
                    onClick={(event) => {
                      event.preventDefault();
                      void window.fileman.openExternalUrl(href);
                    }}
                  >
                    {children}
                  </a>
                ) : (
                  <span>{children}</span>
                )
            }}
          >
            {result.text}
          </ReactMarkdown>
        </div>
      ) : (
        <>
          {banner}
          <pre className="preview-text">{result.text}</pre>
        </>
      );
  }

  return (
    <section className={`pane preview-pane${active ? ' active' : ''}`} onMouseDown={onActivate}>
      <div className="pane-head">
        <div className="pane-head-row">
          <div className="preview-head-title" title={target?.path ?? ''}>
            <span className={`badge${active ? ' active' : ' idle'}`}>
              {active ? 'Active' : 'Idle'}
            </span>
            <Icon name="image" />
            <span className="preview-name">{name || 'Preview'}</span>
          </div>
          <div className="pane-pills">
            <button
              type="button"
              className="pill"
              title="Open in default app"
              aria-label="Open in default app"
              disabled={!target}
              onClick={() => target && onOpen(target.path)}
            >
              <Icon name="file" />
            </button>
            <button
              type="button"
              className="pill"
              title="Browse this folder"
              aria-label="Browse this folder"
              disabled={!target}
              onClick={() => target && onBrowseFolder(target.path)}
            >
              <Icon name="folder" />
            </button>
            <button
              type="button"
              className="pill"
              title="Close right pane"
              aria-label="Close right pane"
              onClick={onClose}
            >
              <Icon name="x" />
            </button>
          </div>
        </div>
        <div className="preview-meta">
          {target
            ? `${kindLabel(result)} · ${sizeLabel(size, name)}${modified ? ` · ${formatModified(modified)}` : ''}`
            : 'Right pane preview'}
        </div>
      </div>
      <div className="preview-body">{body}</div>
    </section>
  );
}
```

- [ ] **Step 3: Append styles to `src/renderer/styles.css`**

After the `.pane.active { … }` rule (inside the Panes section), add:

```css
/* —— Preview pane —— */
.preview-head-title {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.preview-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-family: var(--mono);
  font-size: 12px;
}

.preview-meta {
  color: var(--muted);
  font-size: 11px;
  font-family: var(--mono);
}

.preview-body {
  flex: 1;
  min-height: 0;
  overflow: auto;
  padding: 12px;
  display: flex;
  flex-direction: column;
}

.preview-empty,
.preview-error {
  margin: auto;
  max-width: 36ch;
  text-align: center;
  color: var(--muted);
  font-size: 13px;
  line-height: 1.5;
}

.preview-error button {
  margin-top: 12px;
}

.preview-banner {
  margin-bottom: 8px;
  padding: 6px 10px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: color-mix(in srgb, var(--panel-2) 80%, transparent);
  color: var(--muted);
  font-size: 11px;
  font-family: var(--mono);
}

.preview-text {
  margin: 0;
  font-family: var(--mono);
  font-size: 12px;
  line-height: 1.55;
  white-space: pre;
  tab-size: 2;
}

.preview-image-wrap {
  flex: 1;
  min-height: 0;
  display: grid;
  place-items: center;
}

.preview-image-wrap img {
  max-width: 100%;
  max-height: 100%;
  object-fit: contain;
}

.preview-markdown {
  max-width: 78ch;
  font-size: 13px;
  line-height: 1.6;
}

.preview-markdown pre {
  font-family: var(--mono);
  font-size: 12px;
  overflow: auto;
}

.preview-markdown a {
  color: var(--accent);
}

.slot-modes {
  display: flex;
  align-items: center;
  gap: 4px;
}
```

- [ ] **Step 4: Typecheck and build the component**

Run: `npm run typecheck && npm run build`
Expected: PASS. The `PreviewPane` is not yet mounted (Task 6), but it must compile.

- [ ] **Step 5: Commit**

```bash
git add package.json package-lock.json src/renderer/preview-pane.tsx src/renderer/styles.css
git commit -m "feat(preview): react preview pane for images, text, markdown and code"
```

---

### Task 6: App wiring — slot lifecycle, follow-selection, toolbar, context menu

**Files:**
- Modify: `src/renderer/main.tsx`
- Modify: `src/shared/context-menu.ts`
- Test: `tests/context-menu.test.ts` (extend)

**Interfaces:**
- Consumes: everything from Tasks 1–5.
- Produces: working right-slot modes; `item:preview` menu command; `FilePane` prop `slotControls`.

- [ ] **Step 1: Update the context-menu test (failing two ways)**

The existing exact-array assertion at `tests/context-menu.test.ts` ("offers the file actions…") will break when Preview is inserted, and the new behaviour needs its own test. Make both edits now.

In that exact-array expectation, insert `'item:preview'` after `'item:open'`:

```ts
    expect(commands(win)).toEqual([
      'item:open',
      'item:preview',
      'file:open-notepad',
      'item:open-cursor',
```

Then add the new test after the existing file-actions test:

```ts
  it('offers Preview only for files', () => {
    const file = buildContextMenu({ kind: 'file', canPaste: false, canTransfer: true }, 'win32');
    expect(commands(file)).toContain('item:preview');
    const dir = buildContextMenu({ kind: 'directory', canPaste: false, canTransfer: true }, 'win32');
    expect(commands(dir)).not.toContain('item:preview');
  });
```

- [ ] **Step 2: Run it to verify it fails**

Run: `npx vitest run tests/context-menu.test.ts`
Expected: FAIL — `item:preview` missing.

- [ ] **Step 3: Add the menu command**

In `src/shared/context-menu.ts`:

- Extend `ContextMenuCommand`:

```ts
export type ContextMenuCommand =
  | 'item:open'
  | 'item:preview'
  | 'item:open-cursor'
  | 'item:copy-path'
  | 'item:terminal'
  | 'item:favorite';
```

- In `buildContextMenu`, for the non-folder branch, insert Preview after Open:

```ts
    : [
        item('Open', 'item:open'),
        item('Preview in Pane', 'item:preview'),
        ...(windows ? [item('Open with Notepad', 'file:open-notepad')] : []),
        item('Open with Cursor', 'item:open-cursor'),
        ...(target.openWith ?? []).map((app) => item(`Open with ${app.label}`, `item:open-app:${app.appId}`))
      ];
```

Run: `npx vitest run tests/context-menu.test.ts` → PASS.

- [ ] **Step 4: Update imports and state in `src/renderer/main.tsx`**

Extend the pane-layout import:

```ts
import {
  clampSplitRatio,
  otherPaneIsListing,
  setLayout,
  setRightSlot,
  toggleMaximize,
  workspaceGridTemplate,
  type RightSlot,
  type WorkspaceLayoutState
} from '../shared/pane-layout.js';
```

Add:

```ts
import type { PreviewTarget } from '../shared/preview.js';
import { PreviewPane } from './preview-pane.js';
```

Extend the layout-prefs import:

```ts
import {
  loadStoredPreviewPath,
  loadStoredWorkspaceLayout,
  storeStoredPreviewPath,
  storeWorkspaceLayout
} from './layout-prefs.js';
```

Add state after `workspaceLayout`:

```tsx
  const [previewTarget, setPreviewTarget] = useState<PreviewTarget | null>(() => {
    const path = loadStoredPreviewPath();
    return path ? { path, name: baseName(path), size: 0 } : null;
  });
```

- [ ] **Step 5: Add slot and preview helpers**

Immediately after `updateWorkspaceLayout`:

```tsx
  const updatePreviewTarget = useCallback((target: PreviewTarget | null) => {
    setPreviewTarget(target);
    storeStoredPreviewPath(target?.path ?? null);
  }, []);

  const setSlot = useCallback(
    (slot: RightSlot) => {
      updateWorkspaceLayout(setRightSlot(workspaceLayout, slot));
      if (slot === 'closed' && active === 'right') setActive('left');
      if (slot === 'preview' && left) {
        const name = primarySelected(left.selected);
        const entry = name ? left.entries.find((item) => item.name === name) : undefined;
        if (name && entry) {
          updatePreviewTarget({
            path: joinLocal(left.path, name),
            name,
            size: entry.size,
            modified: entry.modified
          });
        }
      }
    },
    [active, left, updatePreviewTarget, updateWorkspaceLayout, workspaceLayout]
  );
```

After `const cmds = …`, add:

```tsx
  const activeListingPane = useCallback((): PaneState | null => {
    if (active === 'left') return left;
    return workspaceLayout.rightSlot === 'browse' ? right : null;
  }, [active, left, right, workspaceLayout.rightSlot]);
```

- [ ] **Step 6: Replace `goActive` with a side-aware helper**

Replace the existing `goActive` block with:

```tsx
  const goSide = useCallback(
    async (side: 'left' | 'right', path: string) => {
      const setter = side === 'left' ? setLeft : setRight;
      try {
        const next = await loadPane(path);
        setter((prev) => {
          if (!prev) return prev;
          const hist = pushPath(historyOf(prev), next.path);
          return {
            ...prev,
            ...next,
            ...hist,
            ...emptySelection(),
            matchNames: new Set(),
            status: next.path,
            listening: null
          };
        });
        pushLog(`[${stamp()}] jump → ${next.path}`);
      } catch (error) {
        pushLog(error instanceof Error ? error.message : String(error));
      }
    },
    [pushLog]
  );

  const goActive = useCallback((path: string) => goSide(active, path), [active, goSide]);
```

- [ ] **Step 7: Replace `addCurrentFavorite`'s pane lookup**

Replace the first two lines of the callback body:

```tsx
  const addCurrentFavorite = useCallback(async (path?: string) => {
    const target = path ?? activeListingPane()?.path;
    if (!target) return;
```

and change its dependency array to `[activeListingPane, pushLog]`.

- [ ] **Step 8: Add the follow-selection effect**

Immediately after the existing keyboard `useEffect` (the one ending with `}, [active, addCurrentFavorite, focusJump]);`), add:

```tsx
  useEffect(() => {
    if (workspaceLayout.rightSlot !== 'preview' || !left) return;
    const name = primarySelected(left.selected);
    if (!name) return;
    const entry = left.entries.find((item) => item.name === name);
    const timer = window.setTimeout(() => {
      updatePreviewTarget({
        path: joinLocal(left.path, name),
        name,
        size: entry?.size ?? 0,
        modified: entry?.modified
      });
    }, 180);
    return () => window.clearTimeout(timer);
  }, [left?.entries, left?.path, left?.selected, updatePreviewTarget, workspaceLayout.rightSlot]);
```

- [ ] **Step 9: Guard Tab and extend the keyboard effect deps**

Replace the Tab block with:

```tsx
      if (event.key === 'Tab') {
        event.preventDefault();
        setActive((side) => {
          if (side === 'left') return workspaceLayout.rightSlot === 'closed' ? 'left' : 'right';
          return 'left';
        });
        return;
      }
```

and change that effect's dependency array from `[active, addCurrentFavorite, focusJump]` to:

```tsx
  }, [active, addCurrentFavorite, focusJump, workspaceLayout.rightSlot]);
```

- [ ] **Step 10: Handle `item:preview` in the menu-command switch**

Insert after the `item:open-cursor` case:

```tsx
        case 'item:preview': {
          const pane = activeListingPane();
          const name = pane ? primarySelected(pane.selected) : null;
          const entry = name && pane ? pane.entries.find((item) => item.name === name) : undefined;
          if (pane && name) {
            updatePreviewTarget({
              path: joinLocal(pane.path, name),
              name,
              size: entry?.size ?? 0,
              modified: entry?.modified
            });
            setSlot('preview');
          }
          break;
        }
```

Change that effect's dependency array to include the new callbacks:

```tsx
  }, [
    active,
    activeListingPane,
    addCurrentFavorite,
    checkForUpdatesNow,
    detectedFileApps,
    fileAppPrefs,
    focusJump,
    launchApp,
    pushLog,
    setSlot,
    updatePreviewTarget
  ]);
```

- [ ] **Step 11: Use the listing pane for active-path and Cursor**

Replace:

```tsx
  const activePath = (active === 'left' ? left : right)?.path ?? '';
```

with:

```tsx
  const activePath = activeListingPane()?.path ?? '';
```

In the toolbar Cursor button, replace the body:

```tsx
              onClick={() => {
                const pane = activeListingPane();
                if (!pane) return;
                const focusName = primarySelected(pane.selected);
                const target = focusName ? joinLocal(pane.path, focusName) : pane.path;
                void api().openWith(target, 'cursor');
              }}
```

and add `disabled={!activeListingPane()}` to that `ToolButton`.

For Back/Forward buttons, replace the `disabled` expressions with:

```tsx
              disabled={(() => {
                const pane = activeListingPane();
                return !pane || !canGoBack(historyOf(pane));
              })()}
```

and

```tsx
              disabled={(() => {
                const pane = activeListingPane();
                return !pane || !canGoForward(historyOf(pane));
              })()}
```

- [ ] **Step 12: Add Split/Preview to the layout toolbar group**

Inside `<div className="tool-group" role="group" aria-label="Workspace layout">`, before the `split-v` button:

```tsx
            {workspaceLayout.rightSlot === 'closed' ? (
              <>
                <ToolButton
                  icon="panel-left-open"
                  label="Split"
                  title="Show the right pane as a folder listing"
                  onClick={() => setSlot('browse')}
                />
                <ToolButton
                  icon="image"
                  label="Preview"
                  title="Show the right pane as a file preview"
                  onClick={() => setSlot('preview')}
                />
              </>
            ) : null}
```

- [ ] **Step 13: Render the right slot by mode**

In the workspace JSX, replace everything between the opening `<main …>` element and the closing `</main>` (the left cell, gutter, and right cell) with:

```tsx
        {workspaceLayout.maximized !== 'right' ? (
          <FilePane
            side="left"
            pane={left}
            active={active === 'left'}
            maximized={workspaceLayout.maximized === 'left'}
            showHidden={showHidden}
            autoNavigate={autoNavigate}
            speechSettings={speechSettings}
            terminalPrefs={terminalPrefs}
            demoText={demoText}
            clipboard={clipboard}
            otherPath={workspaceLayout.rightSlot === 'browse' ? right.path : null}
            onActivate={() => setActive('left')}
            onChange={setLeft}
            onLog={pushLog}
            onClipboard={setClipboard}
            onToggleMaximize={() => updateWorkspaceLayout(toggleMaximize(workspaceLayout, 'left'))}
            onRefreshPeer={() => refreshSide('right')}
            askText={askText}
            onOpenFile={openFile}
            openWithFor={openWithFor}
            onRegisterCommands={(c) => {
              leftCommands.current = c;
            }}
          />
        ) : null}
        {!workspaceLayout.maximized && workspaceLayout.rightSlot !== 'closed' ? (
          <div
            className={`workspace-gutter ${workspaceLayout.layout === 'split-h' ? 'horizontal' : 'vertical'}`}
            role="separator"
            aria-orientation={workspaceLayout.layout === 'split-h' ? 'horizontal' : 'vertical'}
            aria-valuenow={Math.round(workspaceLayout.ratio * 100)}
            title="Drag to resize"
            onPointerDown={(event) => {
              const box = workspaceRef.current?.getBoundingClientRect();
              if (!box) return;
              event.preventDefault();
              (event.target as HTMLElement).setPointerCapture(event.pointerId);
              dragRef.current = {
                start: workspaceLayout.layout === 'split-h' ? event.clientY : event.clientX,
                ratio: workspaceLayout.ratio,
                vertical: workspaceLayout.layout === 'split-v'
              };
            }}
            onPointerMove={(event) => {
              const drag = dragRef.current;
              const box = workspaceRef.current?.getBoundingClientRect();
              if (!drag || !box) return;
              const span = drag.vertical ? box.width : box.height;
              if (span <= 0) return;
              const delta = (drag.vertical ? event.clientX : event.clientY) - drag.start;
              updateWorkspaceLayout({
                ...workspaceLayout,
                ratio: clampSplitRatio(drag.ratio + delta / span)
              });
            }}
            onPointerUp={() => {
              dragRef.current = null;
            }}
            onPointerCancel={() => {
              dragRef.current = null;
            }}
            onDoubleClick={() =>
              updateWorkspaceLayout({ ...workspaceLayout, ratio: 0.5 })
            }
          />
        ) : null}
        {workspaceLayout.rightSlot !== 'closed' && workspaceLayout.maximized !== 'left' ? (
          workspaceLayout.rightSlot === 'preview' ? (
            <PreviewPane
              target={previewTarget}
              active={active === 'right'}
              onActivate={() => setActive('right')}
              onOpen={(path) => void openFile(path, baseName(path))}
              onBrowseFolder={(path) => {
                setSlot('browse');
                void goSide('right', parentLocal(path));
              }}
              onClose={() => setSlot('closed')}
            />
          ) : (
            <FilePane
              side="right"
              pane={right}
              active={active === 'right'}
              maximized={workspaceLayout.maximized === 'right'}
              showHidden={showHidden}
              autoNavigate={autoNavigate}
              speechSettings={speechSettings}
              terminalPrefs={terminalPrefs}
              demoText={demoText}
              clipboard={clipboard}
              otherPath={left.path}
              slotControls={{
                mode: 'browse',
                onSelect: (mode) => setSlot(mode),
                onClose: () => setSlot('closed')
              }}
              onActivate={() => setActive('right')}
              onChange={setRight}
              onLog={pushLog}
              onClipboard={setClipboard}
              onToggleMaximize={() => updateWorkspaceLayout(toggleMaximize(workspaceLayout, 'right'))}
              onRefreshPeer={() => refreshSide('left')}
              askText={askText}
              onOpenFile={openFile}
              openWithFor={openWithFor}
              onRegisterCommands={(c) => {
                rightCommands.current = c;
              }}
            />
          )
        ) : null}
```

`goSide` is declared in the callback section above the JSX, and `parentLocal` / `baseName` are already imported in `main.tsx`.

- [ ] **Step 14: Add slot controls to `FilePane`**

In `FilePane`'s props type, change `otherPath: string;` to `otherPath: string | null;`. Then add after it (Step 16 guards every use):

```tsx
  slotControls?: {
    mode: 'browse' | 'preview';
    onSelect: (mode: 'browse' | 'preview') => void;
    onClose: () => void;
  };
```

Destructure `slotControls` with the other props. In the `.pane-pills` markup, insert **before** the maximize button:

```tsx
            {slotControls ? (
              <div className="slot-modes" role="group" aria-label="Right pane mode">
                <button
                  type="button"
                  className={`pill${slotControls.mode === 'browse' ? ' lit' : ''}`}
                  title="Right pane: folder listing"
                  aria-label="Right pane folder listing"
                  aria-pressed={slotControls.mode === 'browse'}
                  onClick={() => slotControls.onSelect('browse')}
                >
                  <Icon name="folder" />
                </button>
                <button
                  type="button"
                  className={`pill${slotControls.mode === 'preview' ? ' lit' : ''}`}
                  title="Right pane: file preview"
                  aria-label="Right pane file preview"
                  aria-pressed={slotControls.mode === 'preview'}
                  onClick={() => slotControls.onSelect('preview')}
                >
                  <Icon name="image" />
                </button>
                <button
                  type="button"
                  className="pill"
                  title="Close right pane"
                  aria-label="Close right pane"
                  onClick={slotControls.onClose}
                >
                  <Icon name="x" />
                </button>
              </div>
            ) : null}
```

- [ ] **Step 15: Guard context-menu transfer**

In `FilePane`'s context-menu description, change:

```tsx
          canTransfer: otherPath !== pane.path,
```

to:

```tsx
          canTransfer: otherPath !== null && otherPath !== pane.path,
```

- [ ] **Step 16: Guard `transferToOther`**

At the top of the callback body, before `requireSelections()`:

```tsx
      if (!otherPath) {
        onLog('Target pane is not a listing.');
        return;
      }
```

TypeScript narrows `otherPath` to `string` for the rest of the function, so the existing `copyLocalEntry` / `moveLocalEntry` calls compile unchanged.

- [ ] **Step 17: Disable F5/F6 toolbar buttons**

Add to both the `Copy →` and `Move →` `ToolButton`s (order of props does not matter):

```tsx
              disabled={!otherPaneIsListing(active, workspaceLayout.rightSlot)}
```

- [ ] **Step 18: Disable listing-only toolbar groups while a preview is active**

Add `disabled={!activeListingPane()}` to the New Folder, New File, Rename, Delete, Copy, Cut buttons in the second and third tool groups, and to the three view-mode buttons (Details/Icons/Thumbnails).

- [ ] **Step 19: Typecheck, run all unit tests, build**

Run: `npm run typecheck && npm test && npm run build`
Expected: PASS. Then launch `npm start` and confirm:

- F5/Copy→ are greyed while the right slot is a preview and the transcript reads `Target pane is not a listing.` when F5 is pressed from the left listing.
- `×` on the right listing collapses it; **Split** reopens it at the remembered path.
- Clicking an image/`.txt`/`.md` on the left updates the right preview.
- Tab cycles listing ↔ preview.

- [ ] **Step 20: Commit**

```bash
git add src/renderer/main.tsx src/shared/context-menu.ts tests/context-menu.test.ts
git commit -m "feat(preview): right slot modes, follow-selection and cross-pane guards"
```

---

### Task 7: ADR, docs, full verification and smoke

**Files:**
- Create: `docs/adr/0006-right-slot-modes-and-preview.md`
- Modify: `SPEC.md`
- Modify: `ROADMAP.md`
- Modify: `PROGRESS.md`

- [ ] **Step 1: Write ADR-0006**

Create `docs/adr/0006-right-slot-modes-and-preview.md`:

```markdown
# 0006 — Right slot modes and main-process file preview

- **Status:** Accepted
- **Date:** 2026-11-30

## Context

The workspace had two fixed directory listings. Users asked to close the right
pane and to preview files (images, text, Markdown, code) in it instead of
launching an external app for a glance.

## Decision

1. The right slot is `browse | preview | closed`, persisted with the workspace
   layout. Left stays a listing; closing the right slot collapses the grid to
   one cell and never leaves a maximized ghost.
2. `FilePane` remains listing-only. A separate `PreviewPane` renders previews;
   preview follows the left listing's selection (180 ms debounce, primary of a
   multi-selection).
3. One IPC channel, `fs:preview`, classifies, validates and reads in main and
   returns a discriminated payload. Caps live only in main: 32 MiB images at a
   4096 px decode edge, 1 MiB text with a truncation flag, NUL-byte binary
   sniff, regular files only, symlinks refused.
4. Markdown renders with `react-markdown` + `remark-gfm` and no raw HTML.
   HTML/XML files are shown as source. Remote images stay blocked by CSP.
   Markdown links open through `shell:openUrl`, which accepts only http(s).
5. When the opposing pane is not a listing, F5/F6, Copy→/Move→, cross-pane
   drops and the context-menu transfer items are disabled with a transcript
   hint. No retargeting into an invisible folder.

## Consequences

- Preview is read-only; editing stays in external editors (ZeroG Edit, Notepad,
  Cursor) through the existing file-app associations.
- PDF, audio, video, SVG and syntax highlighting are deferred; they need a
  custom protocol or a heavier renderer.
- The slot union leaves room for a future Terminal tab without another model
  change.
```

- [ ] **Step 2: Update SPEC.md**

Append to the acceptance table:

```markdown
| M11 | Right pane closes (left fills the window) and reopens as a listing or a preview |
| M12 | Right pane previews images, text, Markdown (sanitized) and source code; HTML shows as source |
| M13 | Copy/move-to-other and cross-pane drops are disabled with a hint when the other pane is not a listing |
```

- [ ] **Step 3: Update ROADMAP.md**

Add to the `Done` table:

```markdown
| D18 | Closable right slot + file preview | P3.7 preview pane; F5/F6 guard |
```

Add to `P3 — Layout & density`:

```markdown
| P3.7 | Right-slot preview | Close/reopen; images, text, Markdown, code; bounded IPC caps | done |
```

- [ ] **Step 4: Update PROGRESS.md**

Add to `Delivered`:

```markdown
- Closable right slot with a read-only preview: images, text, Markdown (no raw HTML) and source code follow the left selection through one bounded `fs:preview` channel (32 MiB image / 1 MiB text caps, binary sniff, symlinks refused); HTML shows as source; F5/F6 and cross-pane drops disable when the peer isn't a listing
```

- [ ] **Step 5: Run the full gate**

Run: `npm run ci`
Expected: typecheck PASS, all tests PASS, build PASS.

- [ ] **Step 6: Manual smoke in the real app**

Run: `npm start`, then verify:

1. Toolbar **Preview** with a file selected opens the right slot in preview mode.
2. Clicking an image, `.txt`, `.md`, `.ts` on the left updates the right preview.
3. A `.pdf` shows the unsupported card with **Open**.
4. A file over 1 MiB shows the truncation banner.
5. `×` on the right pane collapses it; **Split** reopens the remembered listing; **Preview** reopens preview.
6. With preview open, F5/Copy→ are disabled and the menu's transfer items are greyed.
7. Relaunch with preview open → last file restored; delete it and re-select → "no longer exists" card.
8. Markdown with a remote image shows alt text and makes no network request.
9. `.html` shows source text.
10. Tab cycles listing ↔ preview; listing shortcuts no-op while preview is active.

If any check fails, fix and re-run `npm run ci` before committing.

- [ ] **Step 7: Commit**

```bash
git add docs/adr/0006-right-slot-modes-and-preview.md SPEC.md ROADMAP.md PROGRESS.md
git commit -m "docs: ADR-0006 and preview-slice progress"
```

- [ ] **Step 8: Checkpoint with Spine**

If the Spine MCP is available, call `checkpoint` with the executing agent's name, summary of the slice, and any follow-ups (PDF/media preview, in-pane editing).

---

## Self-Review Notes

- Spec §3.1 → Task 1; §4.1 → Task 2; §4.2 → Task 3; §4.3 → Task 4; §5 → Task 5;
  §6/§5.3/§7 → Task 6; §8 → Tasks 3–5; §9 → Tasks 1–4 and Task 7;
  §10 → all tasks.
- Signatures used later match their definitions: `readPreview(path, deps?)`,
  `PreviewResult` union, `setRightSlot`, `otherPaneIsListing`,
  `PreviewPane` props, `FilePane.slotControls`, nullable `otherPath`.
- No placeholder text; every code step contains the content to paste.

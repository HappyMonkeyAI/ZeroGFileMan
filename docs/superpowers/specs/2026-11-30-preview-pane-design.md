# Design spec — Closable right slot and file preview pane

- **Date:** 2026-11-30
- **Status:** Draft for review
- **Scope:** ZeroG FileMan v0.4 slice
- **Related:** ADR-0004 (F5/F6 to other pane), ADR-0006 (to be written with this slice), SPEC M1–M10, ROADMAP P1.4 / P3.1

## 1. Problem

The workspace is a fixed two-slot grid. Both slots must be directory listings, so the
second pane is wasted when the user only wants to look at a file that the first pane
lists. Users should be able to:

1. close the right slot so the left listing fills the window;
2. reopen the right slot, either as a listing or as a preview of the selected file;
3. see images, plain text, Markdown, and source code previewed in the right slot,
   following the selection in the left listing.

## 2. Decisions (agreed in brainstorm 2026-11-30)

| # | Decision |
|---|----------|
| D1 | Two content slots. The state model allows either slot to host a listing or a preview, but the v1 UI exposes preview and close on the **right** slot only; the left slot is always a listing. |
| D2 | Preview **follows the selection** in the left listing, debounced. It follows while the right slot is in preview mode; switching the slot to Directory or Closed stops following (no separate follow toggle in v1). The toolbar and context menu also open a preview explicitly. |
| D3 | v1 preview types: **images, plain text, Markdown (sanitized), source code** — read-only. Everything else shows an unsupported card with Open. |
| D4 | When the opposing pane is not a listing (preview or closed), **F5/F6, Copy →, Move → and cross-pane drops are disabled** with an explicit status hint. |
| D5 | Approach B: `FilePane` stays listing-only; a new `PreviewPane` component owns preview rendering. The right slot's mode lives in workspace layout state. |

Non-goals for v1: editing/saving, PDF/audio/video/HTML *rendering*, SVG preview, tabs,
syntax highlighting, file watching, closing the left pane, UTF-16/legacy encodings.

## 3. State model

### 3.1 Workspace layout (`src/shared/pane-layout.ts`)

```ts
export type RightSlot = 'browse' | 'preview' | 'closed';

export type WorkspaceLayoutState = {
  layout: WorkspaceLayout;   // 'split-v' | 'split-h'
  maximized: PaneSide | null;
  ratio: number;
  rightSlot: RightSlot;      // new; default 'browse'
};
```

Rules:

- `parseWorkspaceLayoutState` defaults `rightSlot` to `'browse'` for older stored
  values and rejects unknown strings the same way it rejects bad `layout` values.
- Invariant: `rightSlot === 'closed'` implies `maximized === null`. Parsing and every
  transition enforce it; closing the right slot clears `maximized`.
- `workspaceGridTemplate` returns a single `1fr / 1fr` cell when `rightSlot === 'closed'`
  (the gutter element is not rendered). `maximized` behaviour is unchanged otherwise.
- `maximized: 'right'` is only reachable while `rightSlot !== 'closed'`.

### 3.2 App state (`src/renderer/main.tsx`)

- Existing `left: PaneState | null` and `right: PaneState | null` stay **loaded while the
  right slot is closed**, preserving the right listing's path and history. Closing only
  changes `workspaceLayout.rightSlot`.
- New `previewTarget: PreviewTarget | null`:

```ts
export type PreviewTarget = {
  path: string;
  name: string;
  size: number;
  modified?: string;
};
```

- `active: 'left' | 'right'` is unchanged. A preview-active right slot registers no
  `PaneCommands`, so listing commands become unavailable while it is active. Closing the
  right slot while it is active sets `active = 'left'`.

### 3.3 Persistence

- `zerogfileman.workspace-layout` gains `rightSlot` (existing helpers in
  `src/renderer/layout-prefs.ts`).
- New key `zerogfileman.preview-path` stores the last previewed absolute path.
  On startup, if `rightSlot === 'preview'` and a path is stored, the renderer calls
  `previewFile(path)`; a missing file yields the unsupported/missing card, and the
  header metadata comes from the preview result.

## 4. Classification and reads

### 4.1 Shared classifier (`src/shared/preview.ts`, new)

```ts
export type PreviewKind = 'image' | 'text' | 'markdown' | 'code' | 'unsupported';

export function previewKindFor(
  name: string,
  kind: 'file' | 'directory' | 'symlink'
): PreviewKind;
```

| Kind | Rules | Notes |
|------|-------|-------|
| image | extension in `jpg jpeg png gif webp bmp ico` | Same allowlist as listing thumbnails; SVG excluded |
| markdown | `md markdown` | |
| text | `txt log csv`; names `LICENSE LICENCE README CHANGELOG COPYING NOTICE .gitignore .editorconfig` | |
| code | `ts tsx js jsx mjs cjs json jsonc css scss sass less html htm xml yml yaml toml ini cfg conf py rb php go rs java kt c h cpp hpp cs swift sql sh bash zsh ps1 bat cmd vue svelte graphql gql`; names `Dockerfile Makefile` | HTML/XML are shown as **source text**, never rendered |
| unsupported | unknown extensions and any non-`file` kind | |

The classifier is extension/name-only and does **not** apply byte caps; caps are enforced
once, in the main process (§4.2), so the renderer cannot widen them.

Rules:

- Extension matching is case-insensitive (reuse `fileExtension` from
  `src/shared/listing-view.ts`).
- An empty file (`size === 0`) with a text/markdown/code name is previewable and shows
  an empty body, not an error.

Caps (exported constants):

```ts
PREVIEW_IMAGE_MAX_BYTES = 32 * 1024 * 1024;
PREVIEW_IMAGE_MAX_EDGE  = 4096;
PREVIEW_TEXT_MAX_BYTES  = 1024 * 1024;   // 1 MiB, truncated beyond
```

### 4.2 Main-process read (`src/main/preview-fs.ts`, new)

One handler, one round trip: main classifies, validates, and reads.

```ts
export type PreviewResult =
  | { kind: 'image'; path: string; name: string; size: number; modified?: string;
      dataUrl: string; width: number; height: number }
  | { kind: 'text' | 'markdown' | 'code'; path: string; name: string; size: number;
      modified?: string; text: string; truncated: boolean }
  | { kind: 'unsupported'; path: string; name: string; size: number; modified?: string;
      reason: 'folder' | 'symlink' | 'not-found' | 'too-large' | 'binary' | 'decode-failed' | 'unsupported-type' };

export function readPreview(path: unknown): Promise<PreviewResult>;
```

Behaviour:

1. `resolveLocalPath(path)` — absolute-path rule applies; invalid input **rejects**.
2. `lstat`; `ENOENT` → `unsupported/not-found`; directory → `unsupported/folder`;
   symlink → `unsupported/symlink` (no follow-through in v1).
3. Classify with `previewKindFor(name, 'file')`.
4. Image → decode through the shared Electron image helper at
   `PREVIEW_IMAGE_MAX_EDGE`. Listings keep their existing 512 px cap. Decode failure →
   `unsupported/decode-failed`; over cap → `unsupported/too-large`. The synchronous
   `createFromPath` fallback probes the image header first and refuses images over 40 MP
   (`IMAGE_FALLBACK_MAX_PIXELS`) or with unreadable headers, returning
   `unsupported/decode-failed`.
5. Text-like → read at most `PREVIEW_TEXT_MAX_BYTES` + 1 byte to detect truncation.
   If the first 8 KiB contains a NUL byte → `unsupported/binary`. Strip a UTF-8 BOM,
   decode with `TextDecoder('utf-8')` (non-fatal replacement). Permission/IO errors
   other than `ENOENT` reject with a readable message.
6. Unsupported type → `unsupported/unsupported-type`.

`src/main/thumbnails.ts` gains an internal `decodeImage(target, edge): Promise<NativeImage>`
shared by `readThumbnail` (existing 32–512 clamp) and `readPreview` (new clamp up to
`PREVIEW_IMAGE_MAX_EDGE`, minimum 64). Listing behaviour and its tests are unchanged.

### 4.3 IPC surface

| Layer | Addition |
|-------|----------|
| `main.ts` | `handle('fs:preview', (_e, path) => readPreview(path))` behind the existing origin check |
| `preload.cjs` | `previewFile: (path) => ipcRenderer.invoke('fs:preview', path)` |
| `types.ts` | `previewFile(path: string): Promise<PreviewResult>` on `FileManApi`; re-export `PreviewResult`, `PreviewKind`, `RightSlot` types |
| `main.ts` | `handle('shell:openUrl', ...)` — `shell.openExternal` only for `http:`/`https:` URLs parsed with `new URL` |

No new protocol, no `file://` in the renderer, no renderer filesystem access.

## 5. Renderer — `src/renderer/preview-pane.tsx` (new)

Props: `{ target: PreviewTarget | null; onOpen(path): void; onBrowseFolder(path): void; onClose(): void; onActivate(): void; active: boolean }`.

### 5.1 Layout

- Rendered by `App` in the right grid cell when `rightSlot !== 'closed'`. When
  `rightSlot === 'preview'` it replaces `FilePane` for the right slot.
- Header: file name (truncated, `title` full path), meta line
  (`kind label · size · modified`), actions **Open**, **Browse this folder**, **Close ×**.
- Body states: empty (`Select a file to preview`), loading, error (message + Retry),
  unsupported card (reason text + Open), image, text/code, Markdown.
- Clicking anywhere in the pane calls `onActivate()`; the cyan active-pane glow follows
  the existing `.pane` styling.

### 5.2 Rendering

- **Image:** `<img>` with `object-fit: contain`, max 100% of the body; `alt` = file name.
- **Text / code:** `<pre>` in JetBrains Mono, horizontal scroll, no wrapping. A banner
  reads `Showing the first 1 MiB of <size>` when `truncated`.
- **Markdown:** `react-markdown` + `remark-gfm`, raw HTML **not** rendered
  (react-markdown's default; no `rehype-raw`, no `dangerouslySetInnerHTML`).
  Links: absolute `http(s)` links call `shell:openUrl`; any other href renders inert.
  Remote images stay blocked by CSP (`img-src 'self' data:`), so they surface as alt
  text — an intentional privacy default.
- **Unsupported:** icon, name, size, a one-line reason
  (folder / symbolic link / missing / too large / binary / cannot decode / no preview),
  and the Open button.

### 5.3 Follow-selection

- Effect in `App`: when `workspaceLayout.rightSlot === 'preview'`, the **left** pane is
  the only listing; its single-selection (or the primary of a multi-selection) drives the
  preview. On change, set a 180 ms debounce timer, then `previewTarget`.
- The pane requests `previewFile` whenever `target.path` changes. Each request carries a
  sequence number; stale responses are dropped. Header metadata comes from the result.
- Directories and unsupported files still become the target so the user sees *why*
  nothing is previewed. Multi-select previews the primary (last-selected) entry.
- Re-selecting a file re-reads it. There is no filesystem watcher in v1.

## 6. Slot lifecycle and toolbar

- Right pane header gains a mode chip (`Directory` / `Preview`) and `×` close.
  Switching to Preview previews the current left selection (or shows the empty state).
- When the right slot is closed the toolbar shows:
  - **Split** — reopen as a listing (restores the remembered right path),
  - **Preview** — reopen as preview of the active left selection.
- Layout toolbar (Side by side / Stacked / Maximize) is unchanged; Maximize-right is
  hidden while the slot is closed. Closing the right slot clears `maximized` and moves
  `active` to `left` if it was there.
- On startup a closed slot stays closed; a preview slot restores its last path.

## 7. Guards

- New pure helper (shared, tested):

```ts
export function otherPaneIsListing(
  active: 'left' | 'right',
  rightSlot: RightSlot
): boolean; // active left → rightSlot === 'browse'; active right is always a listing
```

- F5 / F6 / Copy → / Move → / context-menu equivalents: when `otherPaneIsListing` is
  false, the buttons render disabled and any attempted shortcut logs
  `Target pane is not a listing.` to the transcript bus. No silent retargeting.
- Cross-pane drag targets exist only inside the opposing `FilePane`; a preview or closed
  slot offers none, so drops onto the preview pane are ignored (no handler).
- Paste inside the same listing, in-pane drag, and all local CRUD are unaffected.
- Tab still cycles left ↔ right; when the preview slot is active, listing shortcuts
  (F2/F5/F6/F7/Delete) are no-ops because no `PaneCommands` are registered.
- Voice jewels render only inside `FilePane`; the preview pane has none in v1.

## 8. Security and trust boundary

- Renderer stays sandboxed with `contextIsolation`, no Node. Every new capability is an
  IPC channel behind the existing `isAppUrl` sender check.
- Paths: both file channels call `resolveLocalPath` in main (absolute only, NUL and
  length checks). `shell:openUrl` takes no path — it parses a URL and rejects anything
  that is not `http:`/`https:`.
- Reads are bounded (32 MiB image / 1 MiB text) and regular-file-only; symlinks and
  directories are refused rather than followed.
- Markdown cannot execute script (no raw HTML, no inline HTML events); HTML files are
  displayed as source text. Remote resources are blocked by CSP.
- `shell:openUrl` accepts only `http:`/`https:` after `new URL()` parsing, mirroring the
  `updates:openRelease` pattern.

## 9. Verification

### Unit (vitest)

- `tests/preview.test.ts`: `previewKindFor` — every allowlisted extension (mixed case),
  known names, unknown extension, directory/symlink, 0-byte text file, classification
  independent of byte size, exported constants.
- `tests/preview-fs.test.ts` (temp dirs, same style as `tests/local-fs.test.ts`):
  UTF-8 text round-trip, BOM strip, truncation at 1 MiB with banner flag, NUL-byte
  binary refusal, `ENOENT` → `not-found`, directory → `folder`, relative path rejects.
  Image decode is covered with a mocked `nativeImage` (empty image → `decode-failed`,
  oversized file → `too-large`).
- `tests/pane-layout.test.ts` (extend): `rightSlot` default/normalisation, closed
  clears `maximized`, collapsed grid template, changes to `setLayout`/`toggleMaximize`.
- Guard helper tests: all four active/slot combinations.

### Hidden-Electron smoke (same harness style as the drag-drop slice)

1. Open preview from the toolbar with a file selected.
2. Click an image on the left → image renders in the right slot.
3. Click `.txt`, `.md`, `.ts` → text, rendered Markdown, mono code.
4. Select a `.pdf` → unsupported card with Open.
5. Select a 1 MiB+ text file → truncation banner.
6. Close the right slot → left fills the window; Split and Preview reappear.
7. Reopen as listing → remembered path returns.
8. F5 with preview slot active as target → disabled + transcript hint.
9. Relaunch with preview slot → last file restored.
10. Delete the previewed file, re-select → missing card.
11. Markdown with a remote image → alt text, no network image.
12. `.html` → source text, not rendered.

Gate: `npm run typecheck`, `npm test`, `npm run build`, then manual dual-pane + jewel
smoke (V3), owner adversarial pass (V4).

## 10. Files

New: `src/shared/preview.ts`, `src/main/preview-fs.ts`, `src/renderer/preview-pane.tsx`,
`tests/preview.test.ts`, `tests/preview-fs.test.ts`,
`docs/adr/0006-right-slot-modes-and-preview.md`.

Changed: `src/shared/pane-layout.ts`, `src/shared/types.ts`, `src/main/main.ts`,
`src/main/preload.cjs`, `src/main/thumbnails.ts`, `src/renderer/main.tsx`,
`src/renderer/layout-prefs.ts`, `src/renderer/styles.css`, `tests/pane-layout.test.ts`,
`SPEC.md`, `ROADMAP.md`, `PROGRESS.md`.

Dependencies added: `react-markdown`, `remark-gfm` (renderer only; no transitive Node
access). Nothing added to main.

## 11. Alternatives considered

- **Listing pane grows a mode (A):** fewer types, but pushes preview responsibilities
  into `FilePane` and grows `main.tsx` further; rejected.
- **Tabbed right slot (C):** more UI machinery than v1 needs; noted as the natural place
  to add a Terminal tab later; rejected for now.
- **Custom protocol for images/media:** unnecessary for the v1 type set; data-URL reads
  reuse the proven thumbnail path. Revisit with PDF/video.
- **Retarget F5/F6 into the previewed file's folder:** invisible destination; rejected.

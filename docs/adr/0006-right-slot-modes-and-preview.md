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
   4096 px display edge, plus a pre-decode pixel bound (40 MP) on the
   synchronous decode fallback, 1 MiB text with a truncation flag, NUL-byte
   binary sniff, regular files only, symlinks refused.
4. Markdown renders with `react-markdown` + `remark-gfm` and no raw HTML.
   HTML/XML files are shown as source. Remote images stay blocked by CSP.
   Markdown links open through `shell:openUrl`, which accepts only http(s).
5. When the opposing pane is not a listing, F5/F6, Copy→/Move→, cross-pane
   drops and the context-menu transfer items are disabled. No retargeting into
   an invisible folder.

## Consequences

- Preview is read-only; editing stays in external editors (ZeroG Edit, Notepad,
  Cursor) through the existing file-app associations.
- PDF, audio, video, SVG and syntax highlighting are deferred; they need a
  custom protocol or a heavier renderer.
- The slot union leaves room for a future Terminal tab without another model
  change.

---
kind: checkpoint
created: 2026-11-30T12:56:11Z
agent: qoder
sha: fad858e
branch: feat/preview-pane
task_id: preview-pane
paths: [.superpowers/sdd/2026-11-30-preview-pane/progress.md, docs/adr/0006-right-slot-modes-and-preview.md, docs/superpowers/specs/2026-11-30-preview-pane-design.md]
verification: {V0: pass, V1: pass, V2: pass, V3: skip, V4: skip}
id: 2026-11-30T1256Z-preview-pane-slice-complete-on-branch-feat-previ
---
# Checkpoint: Preview pane slice complete on branch feat/preview-pane (13 commits, a1ebb71..f…

## Summary

Preview pane slice complete on branch feat/preview-pane (13 commits, a1ebb71..fad858e). Right slot is browse|preview|closed; bounded fs:preview IPC with 32 MiB/4096 px/1 MiB caps, binary sniff, symlinks refused, pre-decode 40 MP header probe on the sync fallback; markdown without raw HTML, http(s)-only external links; F5/F6 + cross-pane guards when the peer isn't a listing. All 7 tasks passed per-task review; final whole-branch review fixed 2 Important + 6 minors; residual JPEG probe window fixed after re-review.

## Done

- T1 right-slot layout state + preview-path persistence
- T2 preview classifier + shared types
- T3 bounded main-process reader
- T4 URL helper + IPC (fs:preview, shell:openUrl)
- T5 PreviewPane + styles (react-markdown, remark-gfm)
- T6 slot lifecycle, follow-selection, context menu, toolbar guards
- T7 ADR-0006, SPEC M11-M13, ROADMAP D18/P3.7, PROGRESS
- Final review fixes: stale target clearing, 40 MP pre-decode bound, guard sweep, docs wording, 1 MiB JPEG probe window
- npm run ci at fad858e: typecheck clean, 36 files / 260 passed / 1 skipped, build OK

## Next

- Owner manual smoke (10-point checklist) on a real display
- Finish branch: merge to main / open PR / keep (user decision)
- Deferred minors in .superpowers/sdd/2026-11-30-preview-pane/progress.md

## Blockers

- Manual UI smoke not runnable in this environment (no display) — owner pass pending

## Decisions

- Explicit 'Preview in Pane' target beats the 180 ms follow-selection on slot entry
- Pre-decode pixel bound (40 MP) only on the synchronous createFromPath fallback; OS thumbnailer path unchanged
- Follow-selection clears previewTarget to null when no left selection (spec empty state)

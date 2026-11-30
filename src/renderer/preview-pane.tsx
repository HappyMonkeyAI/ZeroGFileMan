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
  const path = target?.path ?? null;
  // Re-selecting the same path must re-read (it may have changed on disk), so
  // the effect keys on the file's identity plus its metadata, not just `path`.
  const key = target ? `${target.path}\u0000${target.size}\u0000${target.modified ?? ''}` : null;
  const [result, setResult] = useState<PreviewResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const seq = useRef(0);

  useEffect(() => {
    // Invalidate any in-flight response before the early return so a target
    // cleared mid-fetch cannot be repopulated by the stale reply.
    const current = ++seq.current;
    if (!key || !path) {
      setResult(null);
      setError(null);
      setLoading(false);
      return;
    }
    // Drop the previous file's payload so the header falls back to `target`
    // metadata instead of showing stale name/size/modified while loading.
    setResult(null);
    setError(null);
    setLoading(true);
    void window.fileman
      .previewFile(path)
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
  }, [key, attempt]);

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
        {result.reason !== 'folder' && result.reason !== 'not-found' && result.reason !== 'symlink' ? (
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
                      void window.fileman
                        .openExternalUrl(href)
                        .catch(() => setError('Could not open that link.'));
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

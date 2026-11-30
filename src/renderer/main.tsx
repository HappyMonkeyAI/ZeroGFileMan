import {
  StrictMode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type DragEvent as ReactDragEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent
} from 'react';
import { createRoot } from 'react-dom/client';
import { driveLetterLabel, windowsDriveRoot } from '../shared/drives.js';
import {
  baseName,
  breadcrumbSegments,
  formatModified,
  formatSize,
  isHiddenName,
  isWindowsPath,
  joinLocal,
  parentLocal
} from '../shared/files.js';
import type { ContextMenuTargetKind } from '../shared/context-menu.js';
import {
  allFileApps,
  appsForExtension,
  BUILTIN_FILE_APPS,
  detectedFileApp,
  extensionOptions,
  fileExtension,
  OPEN_APP_COMMAND_PREFIX,
  parseExtensionList,
  parseFileAppPrefs,
  resolveAppArgs,
  resolveDefaultApp,
  type DetectedApp,
  type FileApp,
  type FileAppPrefs
} from '../shared/file-apps.js';
import { endpointNotices } from '../shared/endpoints.js';
import { entryNameProblem } from '../shared/entry-name.js';
import { templateChoice } from '../shared/text-dialog.js';
import {
  DRAG_MIME,
  decodeDragPayload,
  dropMode,
  encodeDragPayload,
  planDrop,
  type DropMode,
  type DropMods
} from '../shared/drag-drop.js';
import { describeError, runReported } from '../shared/file-op.js';
import { fuzzyMatchEntries, fuzzyMatchHits, parseActionCommand } from '../shared/fuzzy-path.js';
import {
  canGoBack,
  canGoForward,
  currentPath,
  initialHistory,
  pushPath,
  stepBack,
  stepForward,
  type HistoryState
} from '../shared/pane-history.js';
import { filterForNavigation } from '../shared/pane-filter.js';
import { isFavoritePath, type Favorite } from '../shared/favorites.js';
import {
  iconPixelSize,
  isThumbnailCandidate,
  stepViewScale,
  thumbPixelSize,
  type ListingViewMode
} from '../shared/listing-view.js';
import {
  nextSortState,
  sortEntriesBy,
  type ListingSortDir,
  type ListingSortKey
} from '../shared/listing-sort.js';
import {
  applyListingClick,
  emptySelection,
  exclusiveSelect,
  primarySelected,
  pruneSelection,
  selectAll
} from '../shared/pane-selection.js';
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
import type { PreviewTarget } from '../shared/preview.js';
import {
  clampTranscriptHeight,
  effectiveTranscriptHeight,
  type TranscriptDrawerState
} from '../shared/transcript-drawer.js';
import type {
  FileEntry,
  SpeechApiKeyStatus,
  SpeechSettings,
  TerminalLauncher,
  TerminalPrefs,
  VoiceMode
} from '../shared/types.js';
import { shouldPrompt, type UpdateState } from '../shared/update.js';
import { shouldStopJewelOnRelease } from '../shared/voice-jewel.js';
import { Icon } from './icons.js';
import {
  loadStoredPreviewPath,
  loadStoredWorkspaceLayout,
  storeStoredPreviewPath,
  storeWorkspaceLayout
} from './layout-prefs.js';
import { loadStoredListingPrefs, storePaneListingPrefs } from './listing-prefs.js';
import { PreviewPane } from './preview-pane.js';
import { SpeechClient, type SpeechWorker } from './speech.js';
import {
  describeDownload,
  SPEECH_LANGUAGES,
  SPEECH_MODELS,
  SPEECH_PRECISIONS,
  supportsLanguageSelection
} from './speech-models.js';
import { loadStoredSpeechSettings, storeSpeechSettings } from './speech-settings.js';
import { loadStoredTerminalPrefs, storeTerminalPrefs } from './terminal-prefs.js';
import { loadStoredFileAppPrefs, storeFileAppPrefs } from './file-apps-settings.js';
import {
  applyTheme,
  isThemeId,
  loadStoredTheme,
  storeTheme,
  type ThemeId
} from './themes.js';
import { loadStoredTranscriptDrawer, storeTranscriptDrawer } from './transcript-prefs.js';
import { loadStoredUpdateSettings, storeUpdateSettings, type UpdateSettings } from './update-settings.js';
import { UpdatePrompt } from './update-prompt.js';
import { useTextDialog, type AskText } from './text-dialog.js';
import { updateSummary } from './update-view.js';
import { isMostlySilence, VoiceRecorder } from './voice.js';
// Fonts are bundled rather than fetched from Google Fonts, so a launch makes
// no network request and the UI looks the same offline.
import '@fontsource-variable/inter';
import '@fontsource-variable/jetbrains-mono';
import './styles.css';

type VoicePhase = 'idle' | 'listening' | 'transcribing';

const thumbCache = new Map<string, string | null>();

// Paths being dragged inside the app; dragover events cannot read the payload.
let activeDragPaths: string[] | null = null;

function EntryThumbnail(props: {
  path: string;
  name: string;
  size: number;
  kind: FileEntry['kind'];
  edge: number;
  fallbackIcon: string;
}) {
  const { path, name, size, kind, edge, fallbackIcon } = props;
  const eligible = isThumbnailCandidate(name, size, kind);
  const [src, setSrc] = useState<string | null>(() =>
    eligible ? (thumbCache.get(path) ?? null) : null
  );
  const [failed, setFailed] = useState(() => eligible && thumbCache.get(path) === null);

  useEffect(() => {
    if (!eligible || failed) return;
    const cached = thumbCache.get(path);
    if (cached !== undefined) {
      setSrc(cached);
      setFailed(cached === null);
      return;
    }
    let cancelled = false;
    void api()
      .readThumbnail(path, Math.max(64, edge * 2))
      .then((result) => {
        const next = result?.dataUrl ?? null;
        thumbCache.set(path, next);
        if (cancelled) return;
        setSrc(next);
        setFailed(next === null);
      })
      .catch(() => {
        thumbCache.set(path, null);
        if (!cancelled) {
          setSrc(null);
          setFailed(true);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [eligible, edge, failed, path]);

  if (src) {
    return <img className="tile-thumb" src={src} alt="" width={edge} height={edge} draggable={false} />;
  }
  return (
    <span className="tile-fallback" style={{ width: edge, height: edge }}>
      <Icon name={fallbackIcon} />
    </span>
  );
}

const speech = new SpeechClient({
  createWorker: () =>
    new Worker(new URL('./voice-worker.ts', import.meta.url), {
      type: 'module'
    }) as unknown as SpeechWorker,
  transcribeServer: (request) => window.fileman.transcribeViaServer(request)
});

type PaneState = {
  path: string;
  entries: FileEntry[];
  /** Ordered selection (last entry is the primary for single-target ops). */
  selected: string[];
  /** Anchor for Shift-range selection. */
  selectionAnchor: string | null;
  matchNames: Set<string>;
  status: string;
  listening: VoiceMode | null;
  filter: string;
  history: string[];
  historyIndex: number;
  viewMode: ListingViewMode;
  viewScale: number;
  sortKey: ListingSortKey;
  sortDir: ListingSortDir;
};

function persistListing(side: 'left' | 'right', pane: PaneState): void {
  storePaneListingPrefs(side, {
    mode: pane.viewMode,
    scale: pane.viewScale,
    sortKey: pane.sortKey,
    sortDir: pane.sortDir
  });
}

type FileClipItem = {
  path: string;
  kind: FileEntry['kind'];
  name: string;
};

type FileClip = {
  mode: 'copy' | 'cut';
  items: FileClipItem[];
};

type PaneCommands = {
  refresh: () => void;
  editPath: () => void;
  newFolder: () => void;
  newFile: () => void;
  rename: () => void;
  delete: () => void;
  copy: () => void;
  cut: () => void;
  paste: () => void;
  copyToOther: () => void;
  moveToOther: () => void;
  copyPath: () => void;
  open: () => void;
  openNotepad: () => void;
  openTerminal: () => void;
  reveal: () => void;
  parent: () => void;
  back: () => void;
  forward: () => void;
  navigateFuzzy: (query: string) => void;
  selectAllVisible: () => void;
  voiceNavigate: () => void;
  voiceAction: () => void;
  /** Context-menu actions on the selected entry. */
  openItem: () => void;
  openCursor: () => void;
  copyItemPath: () => void;
  terminalItem: () => void;
  selectedItemPath: () => string | null;
};

function historyOf(pane: PaneState): HistoryState {
  return { history: pane.history, historyIndex: pane.historyIndex };
}

function api() {
  return window.fileman;
}

function stamp(): string {
  return new Date().toLocaleTimeString(undefined, { hour12: false });
}

async function loadPane(path?: string): Promise<Pick<PaneState, 'path' | 'entries'>> {
  const listing = await api().listLocalDirectory(path);
  return { path: listing.path, entries: listing.entries };
}

/** Drive letter dropdown beside the path root (Windows panes only). */
function DrivePicker(props: {
  currentRoot: string;
  onSelect: (root: string) => void;
}) {
  const { currentRoot, onSelect } = props;
  const [open, setOpen] = useState(false);
  const [drives, setDrives] = useState<string[]>([currentRoot]);
  const [loading, setLoading] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);

  const refreshDrives = useCallback(() => {
    setLoading(true);
    void api()
      .listLocalDrives()
      .then((next) => {
        const roots = next.length ? next : [currentRoot];
        if (!roots.some((root) => root.toLowerCase() === currentRoot.toLowerCase())) {
          roots.unshift(currentRoot);
        }
        setDrives(roots);
      })
      .catch(() => setDrives([currentRoot]))
      .finally(() => setLoading(false));
  }, [currentRoot]);

  useEffect(() => {
    if (!open) return;
    refreshDrives();
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKey, true);
    };
  }, [open, refreshDrives]);

  return (
    <div className="drive-picker" ref={rootRef}>
      <button
        type="button"
        className={`drive-btn${open ? ' open' : ''}`}
        title="Change drive"
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <span>{driveLetterLabel(currentRoot)}</span>
        <Icon name="chevron-down" />
      </button>
      {open ? (
        <ul className="drive-menu" role="listbox" aria-label="Drives">
          {loading && drives.length <= 1 ? (
            <li className="drive-menu-empty">Scanning…</li>
          ) : null}
          {drives.map((root) => {
            const selected = root.toLowerCase() === currentRoot.toLowerCase();
            return (
              <li key={root} role="option" aria-selected={selected}>
                <button
                  type="button"
                  className={`drive-option${selected ? ' selected' : ''}`}
                  onClick={() => {
                    setOpen(false);
                    if (!selected) onSelect(root);
                  }}
                >
                  {driveLetterLabel(root)}
                </button>
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}

function ToolButton(props: {
  icon: string;
  label?: string;
  hint?: string;
  title: string;
  tone?: 'accent' | 'warn' | 'danger' | 'ok' | 'violet' | 'sky' | 'teal';
  danger?: boolean;
  disabled?: boolean;
  onClick: () => void;
}) {
  const { icon, label, hint, title, tone, danger, disabled, onClick } = props;
  const toneClass = tone ? `${tone}-i` : '';
  return (
    <button
      type="button"
      className={`tool${label ? '' : ' icon-only'}${danger ? ' danger' : ''}`}
      title={title}
      aria-label={title}
      disabled={disabled}
      onClick={onClick}
    >
      <span className={`tool-icon ${toneClass}`.trim()}>
        <Icon name={icon} />
      </span>
      {label ? <span className="tool-label">{label}</span> : null}
      {hint ? <span className="tool-hint hint">{hint}</span> : null}
    </button>
  );
}

function FilePane(props: {
  side: 'left' | 'right';
  pane: PaneState;
  active: boolean;
  maximized: boolean;
  showHidden: boolean;
  autoNavigate: boolean;
  speechSettings: SpeechSettings;
  terminalPrefs: TerminalPrefs;
  demoText: string;
  clipboard: FileClip | null;
  otherPath: string | null;
  slotControls?: {
    mode: 'browse' | 'preview';
    onSelect: (mode: 'browse' | 'preview') => void;
    onClose: () => void;
  };
  onActivate: () => void;
  onChange: (next: PaneState) => void;
  onLog: (message: string) => void;
  onClipboard: (clip: FileClip | null) => void;
  onToggleMaximize: () => void;
  onRefreshPeer?: () => void;
  onRegisterCommands: (commands: PaneCommands | null) => void;
  askText: AskText;
  onOpenFile: (path: string, name: string) => Promise<void>;
  openWithFor: (name: string) => FileApp[];
}) {
  const {
    side,
    pane,
    active,
    maximized,
    showHidden,
    autoNavigate,
    speechSettings,
    terminalPrefs,
    demoText,
    clipboard,
    otherPath,
    slotControls,
    onActivate,
    onChange,
    onLog,
    onClipboard,
    onToggleMaximize,
    onRefreshPeer,
    onRegisterCommands,
    askText,
    onOpenFile,
    openWithFor
  } = props;

  const showMenu = useCallback(
    (kind: ContextMenuTargetKind, entryName?: string) => {
      const openWith = entryName
        ? openWithFor(entryName).map((app) => ({ label: app.name, appId: app.id }))
        : [];
      void api()
        .showContextMenu({
          kind,
          canPaste: Boolean(clipboard),
          canTransfer: otherPath !== null && otherPath !== pane.path,
          ...(openWith.length ? { openWith } : {})
        })
        .catch((error: unknown) => onLog(`Context menu failed: ${describeError(error)}`));
    },
    [clipboard, onLog, openWithFor, otherPath, pane.path]
  );

  const openTerminalHere = useCallback(
    (dir: string) =>
      api().openTerminal(dir, {
        launcher: terminalPrefs.launcher,
        customCommand: terminalPrefs.customCommand
      }),
    [terminalPrefs.customCommand, terminalPrefs.launcher]
  );

  const crumbs = useMemo(() => breadcrumbSegments(pane.path), [pane.path]);
  const driveRoot = useMemo(() => windowsDriveRoot(pane.path), [pane.path]);
  const pathCrumbs = driveRoot ? crumbs.slice(1) : crumbs;
  const [pathDraft, setPathDraft] = useState<string | null>(null);
  const [pathError, setPathError] = useState<string | null>(null);
  const pathInputRef = useRef<HTMLInputElement | null>(null);
  const filterInputRef = useRef<HTMLInputElement | null>(null);
  const editingPath = pathDraft !== null;
  const visible = useMemo(() => {
    const q = pane.filter.trim().toLowerCase();
    const filtered = pane.entries.filter((e) => {
      if (!showHidden && isHiddenName(e.name)) return false;
      if (!q) return true;
      return e.name.toLowerCase().includes(q);
    });
    return sortEntriesBy(filtered, pane.sortKey, pane.sortDir);
  }, [pane.entries, pane.filter, pane.sortDir, pane.sortKey, showHidden]);
  const recorderRef = useRef<VoiceRecorder | null>(null);
  const pressRef = useRef<{ mode: VoiceMode; at: number; releaseWillStop: boolean } | null>(null);
  const pendingStartRef = useRef<Promise<boolean> | null>(null);
  const limitTimerRef = useRef<number | null>(null);
  const [voicePhase, setVoicePhase] = useState<VoicePhase>('idle');
  const selectedSet = useMemo(() => new Set(pane.selected), [pane.selected]);
  const selectedEntries = useMemo(
    () => visible.filter((entry) => selectedSet.has(entry.name)),
    [selectedSet, visible]
  );
  const primaryName = primarySelected(pane.selected);
  const selectedEntry = primaryName
    ? (visible.find((e) => e.name === primaryName) ??
        pane.entries.find((e) => e.name === primaryName) ??
        null)
    : null;
  const dirs = visible.filter((e) => e.kind === 'directory' || e.kind === 'symlink').length;
  const files = visible.length - dirs;
  const visibleNames = useMemo(() => visible.map((entry) => entry.name), [visible]);

  const clearVoiceLimit = useCallback(() => {
    if (limitTimerRef.current != null) {
      window.clearTimeout(limitTimerRef.current);
      limitTimerRef.current = null;
    }
  }, []);

  const bus = useCallback(
    (message: string) => {
      onLog(`[${stamp()}] ${message}`);
    },
    [onLog]
  );

  /** Resolves to null once the pane moved, or to the failure message. */
  const navigateTo = useCallback(
    async (
      path: string,
      options: { record?: boolean; history?: HistoryState } = {}
    ): Promise<string | null> => {
      const record = options.record !== false;
      try {
        const next = await loadPane(path);
        const hist = options.history ?? (record ? pushPath(historyOf(pane), next.path) : historyOf(pane));
        onChange({
          ...pane,
          ...next,
          ...hist,
          ...emptySelection(),
          matchNames: new Set(),
          status: next.path,
          listening: null,
          filter: filterForNavigation(pane.path, next.path, pane.filter)
        });
        onLog(`[${stamp()}] Focus → ${next.path}`);
        return null;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        onLog(message);
        return message;
      }
    },
    [onChange, onLog, pane]
  );

  const openPathEdit = useCallback(() => {
    setPathError(null);
    setPathDraft((current) => current ?? pane.path);
    const input = pathInputRef.current;
    if (input) {
      input.focus();
      input.select();
    }
  }, [pane.path]);

  const closePathEdit = useCallback(() => {
    setPathDraft(null);
    setPathError(null);
  }, []);

  const commitPathEdit = useCallback(async () => {
    const next = (pathDraft ?? '').trim();
    if (!next) {
      setPathError('Type a folder path first.');
      return;
    }
    const failure = await navigateTo(next);
    if (failure) {
      setPathError(failure.includes('ENOENT') ? 'No folder at that path.' : describeError(failure));
      pathInputRef.current?.focus();
      return;
    }
    closePathEdit();
  }, [closePathEdit, navigateTo, pathDraft]);

  const copyPathDraft = useCallback(() => {
    const text = pathDraft ?? '';
    if (!text) return;
    void api()
      .copyText(text)
      .then(() => onLog(`[${stamp()}] copy path ${text}`))
      .catch((error: unknown) => onLog(`Copy failed: ${describeError(error)}`));
  }, [onLog, pathDraft]);

  const attachPathInput = useCallback((node: HTMLInputElement | null) => {
    pathInputRef.current = node;
    if (node) {
      node.focus();
      node.select();
    }
  }, []);

  const setSelection = useCallback(
    (next: { selected: string[]; selectionAnchor: string | null }) => {
      onChange({
        ...pane,
        selected: next.selected,
        selectionAnchor: next.selectionAnchor
      });
    },
    [onChange, pane]
  );

  const selectEntry = useCallback(
    (name: string, mods: { ctrl: boolean; shift: boolean }) => {
      setSelection(
        applyListingClick(
          { selected: pane.selected, selectionAnchor: pane.selectionAnchor },
          visibleNames,
          name,
          mods
        )
      );
    },
    [pane.selected, pane.selectionAnchor, setSelection, visibleNames]
  );

  const goBack = useCallback(async () => {
    const stepped = stepBack(historyOf(pane));
    if (!stepped) return;
    await navigateTo(currentPath(stepped), { record: false, history: stepped });
  }, [navigateTo, pane]);

  const goForward = useCallback(async () => {
    const stepped = stepForward(historyOf(pane));
    if (!stepped) return;
    await navigateTo(currentPath(stepped), { record: false, history: stepped });
  }, [navigateTo, pane]);

  const refresh = useCallback(async () => {
    const next = await loadPane(pane.path);
    const existing = new Set(next.entries.map((entry) => entry.name));
    const selected = pruneSelection(pane.selected, existing);
    onChange({
      ...pane,
      ...next,
      selected,
      selectionAnchor:
        pane.selectionAnchor && existing.has(pane.selectionAnchor)
          ? pane.selectionAnchor
          : primarySelected(selected),
      status: `Refreshed ${next.path}`,
      listening: null
    });
    onLog(`[${stamp()}] Refreshed ${next.path} (${next.entries.length} entries)`);
  }, [onChange, onLog, pane]);

  const requireSelection = useCallback((): { path: string; kind: FileEntry['kind']; name: string } | null => {
    if (!selectedEntry) {
      onLog('Select a file or folder first.');
      return null;
    }
    return {
      path: joinLocal(pane.path, selectedEntry.name),
      kind: selectedEntry.kind,
      name: selectedEntry.name
    };
  }, [onLog, pane.path, selectedEntry]);

  const requireSelections = useCallback((): FileClipItem[] | null => {
    if (!selectedEntries.length) {
      onLog('Select a file or folder first.');
      return null;
    }
    return selectedEntries.map((entry) => ({
      path: joinLocal(pane.path, entry.name),
      kind: entry.kind,
      name: entry.name
    }));
  }, [onLog, pane.path, selectedEntries]);

  const transferToOther = useCallback(
    async (mode: 'copy' | 'move') => {
      if (!otherPath) {
        onLog('Target pane is not a listing.');
        return;
      }
      const items = requireSelections();
      if (!items) return;
      if (otherPath === pane.path) {
        onLog('Other pane is the same directory.');
        return;
      }
      let ok = 0;
      for (const item of items) {
        try {
          const dest =
            mode === 'copy'
              ? await api().copyLocalEntry(item.path, otherPath)
              : await api().moveLocalEntry(item.path, otherPath);
          ok += 1;
          onLog(`[${stamp()}] ${mode} → other pane: ${baseName(dest)}`);
        } catch (error) {
          onLog(error instanceof Error ? error.message : String(error));
        }
      }
      await refresh();
      onRefreshPeer?.();
      if (items.length > 1) {
        onLog(`[${stamp()}] ${mode} → other pane: ${ok}/${items.length} done`);
      }
    },
    [onLog, onRefreshPeer, otherPath, pane.path, refresh, requireSelections]
  );

  const doNewFolder = useCallback(async () => {
    const platform = isWindowsPath(pane.path) ? 'win32' : 'posix';
    const name = await askText({
      title: 'New folder',
      defaultValue: 'New Folder',
      validate: (value) => entryNameProblem(value, platform)
    });
    if (!name) return;
    await runReported(
      `New folder “${name}”`,
      async () => {
        await api().createLocalDirectory(joinLocal(pane.path, name));
        const next = await loadPane(pane.path);
        onChange({
          ...pane,
          ...next,
          ...exclusiveSelect(name),
          matchNames: new Set(),
          status: `Created ${name}`,
          listening: null
        });
        onLog(`[${stamp()}] mkdir ${name}`);
      },
      onLog
    );
  }, [askText, onChange, onLog, pane]);

  const FILE_TEMPLATES = useMemo(() => [
    { label: 'Text Document', ext: '.txt', content: '' },
    { label: 'Markdown', ext: '.md', content: '# New Document\n\n' },
    { label: 'JSON', ext: '.json', content: '{\n  \n}\n' },
    { label: 'JavaScript', ext: '.js', content: '// New JavaScript file\n' },
    { label: 'TypeScript', ext: '.ts', content: '// New TypeScript file\n' },
    { label: 'HTML', ext: '.html', content: '<!DOCTYPE html>\n<html lang="en">\n<head>\n  <meta charset="UTF-8">\n  <meta name="viewport" content="width=device-width, initial-scale=1.0">\n  <title>New Document</title>\n</head>\n<body>\n  \n</body>\n</html>\n' },
    { label: 'CSS', ext: '.css', content: '/* New stylesheet */\n' },
    { label: 'Python', ext: '.py', content: '#!/usr/bin/env python3\n# New Python file\n' },
    { label: 'Shell Script', ext: '.sh', content: '#!/bin/bash\n# New shell script\n' },
    { label: 'XML', ext: '.xml', content: '<?xml version="1.0" encoding="UTF-8"?>\n<root>\n  \n</root>\n' }
  ], []);

  const doNewFile = useCallback(async () => {
    const selectedType = await askText({
      title: 'New file — choose type',
      message: FILE_TEMPLATES.map((t, i) => `${i + 1}. ${t.label}`).join('\n'),
      defaultValue: '1',
      confirmLabel: 'Next',
      validate: (value) =>
        templateChoice(value, FILE_TEMPLATES.length) === null
          ? `Enter a number 1–${FILE_TEMPLATES.length}.`
          : null
    });
    if (!selectedType) return;
    const typeIndex = templateChoice(selectedType, FILE_TEMPLATES.length);
    if (typeIndex === null) return;

    const template = FILE_TEMPLATES[typeIndex]!;
    const platform = isWindowsPath(pane.path) ? 'win32' : 'posix';
    const withExt = (value: string) => (value.endsWith(template.ext) ? value : value + template.ext);
    const name = await askText({
      title: `New ${template.label} name`,
      defaultValue: `New File${template.ext}`,
      validate: (value) => entryNameProblem(withExt(value), platform)
    });
    if (!name) return;
    const fileName = withExt(name);

    await runReported(
      `New file "${fileName}"`,
      async () => {
        await api().createLocalFile(joinLocal(pane.path, fileName), template.content);
        await navigateTo(pane.path);
        onLog(`[${stamp()}] create ${fileName}`);
      },
      onLog
    );
  }, [FILE_TEMPLATES, askText, navigateTo, onLog, pane.path]);

  const doRename = useCallback(async () => {
    const sel = requireSelection();
    if (!sel) return;
    const platform = isWindowsPath(pane.path) ? 'win32' : 'posix';
    const next = await askText({
      title: 'Rename',
      message: sel.name,
      defaultValue: sel.name,
      validate: (value) => entryNameProblem(value, platform)
    });
    if (!next || next === sel.name) return;
    await runReported(
      `Rename “${sel.name}”`,
      async () => {
        await api().renameLocalEntry(sel.path, joinLocal(pane.path, next));
        await refresh();
        onLog(`[${stamp()}] rename ${sel.name} → ${next}`);
      },
      onLog
    );
  }, [askText, onLog, pane.path, refresh, requireSelection]);

  const doDelete = useCallback(async () => {
    const items = requireSelections();
    if (!items) return;
    const label =
      items.length === 1
        ? items[0]!.kind === 'directory'
          ? `Delete empty folder “${items[0]!.name}”? (non-empty refused)`
          : `Delete “${items[0]!.name}”?`
        : `Delete ${items.length} items? (non-empty folders refused)`;
    if (!window.confirm(label)) return;
    let ok = 0;
    for (const item of items) {
      try {
        await api().removeLocalEntry(item.path, item.kind);
        ok += 1;
        onLog(`[${stamp()}] delete ${item.name}`);
      } catch (error) {
        onLog(error instanceof Error ? error.message : String(error));
      }
    }
    await refresh();
    if (items.length > 1) onLog(`[${stamp()}] delete: ${ok}/${items.length} done`);
  }, [onLog, refresh, requireSelections]);

  const doCopyClip = useCallback(
    (mode: 'copy' | 'cut') => {
      const items = requireSelections();
      if (!items) return;
      onClipboard({ mode, items });
      const label =
        items.length === 1
          ? items[0]!.name
          : `${items.length} items`;
      onChange({
        ...pane,
        status: mode === 'copy' ? `Copied ${label}` : `Cut ${label}`,
        listening: null
      });
      onLog(`[${stamp()}] ${mode} ${label}`);
    },
    [onChange, onClipboard, onLog, pane, requireSelections]
  );

  const doPaste = useCallback(async () => {
    if (!clipboard?.items.length) {
      onLog('Clipboard is empty.');
      return;
    }
    let ok = 0;
    for (const item of clipboard.items) {
      try {
        const dest =
          clipboard.mode === 'copy'
            ? await api().copyLocalEntry(item.path, pane.path)
            : await api().moveLocalEntry(item.path, pane.path);
        ok += 1;
        onLog(`[${stamp()}] paste → ${baseName(dest)}`);
      } catch (error) {
        onLog(error instanceof Error ? error.message : String(error));
      }
    }
    if (clipboard.mode === 'cut') onClipboard(null);
    await refresh();
    onRefreshPeer?.();
    if (clipboard.items.length > 1) {
      onLog(`[${stamp()}] paste: ${ok}/${clipboard.items.length} done`);
    }
  }, [clipboard, onClipboard, onLog, onRefreshPeer, pane.path, refresh]);

  const [dropHint, setDropHint] = useState<{ target: string; mode: DropMode } | null>(null);
  const dragDepth = useRef(new Map<string, number>());

  const dragPreviewMode = useCallback((mods: DropMods, targetDir: string): DropMode => {
    const source = activeDragPaths?.[0];
    return source ? dropMode(mods, source, targetDir) : mods.ctrl ? 'copy' : 'move';
  }, []);

  const performDrop = useCallback(
    async (paths: string[], targetDir: string, mods: DropMods) => {
      const plan = planDrop(paths, targetDir, mods);
      if (!plan.items.length) {
        onLog(`[${stamp()}] drop: nothing to do here`);
        return;
      }
      let ok = 0;
      for (const item of plan.items) {
        try {
          const dest =
            item.mode === 'copy'
              ? await api().copyLocalEntry(item.path, targetDir)
              : await api().moveLocalEntry(item.path, targetDir);
          ok += 1;
          onLog(`[${stamp()}] ${item.mode} → ${targetDir}: ${baseName(dest)}`);
        } catch (error) {
          onLog(describeError(error));
        }
      }
      await refresh();
      onRefreshPeer?.();
      if (plan.items.length > 1) onLog(`[${stamp()}] drop: ${ok}/${plan.items.length} done`);
    },
    [onLog, onRefreshPeer, refresh]
  );

  const dropTargetProps = useCallback(
    (targetDir: string) => {
      const hasPayload = (event: ReactDragEvent) => Array.from(event.dataTransfer.types).includes(DRAG_MIME);
      const modsOf = (event: ReactDragEvent): DropMods => ({
        ctrl: event.ctrlKey || event.metaKey,
        shift: event.shiftKey
      });
      const hint = (event: ReactDragEvent) => {
        const mode = dragPreviewMode(modsOf(event), targetDir);
        setDropHint((prev) =>
          prev && prev.target === targetDir && prev.mode === mode ? prev : { target: targetDir, mode }
        );
      };
      return {
        onDragEnter: (event: ReactDragEvent) => {
          if (!hasPayload(event)) return;
          event.preventDefault();
          event.stopPropagation();
          dragDepth.current.set(targetDir, (dragDepth.current.get(targetDir) ?? 0) + 1);
          hint(event);
        },
        onDragOver: (event: ReactDragEvent) => {
          if (!hasPayload(event)) return;
          event.preventDefault();
          event.stopPropagation();
          event.dataTransfer.dropEffect = dragPreviewMode(modsOf(event), targetDir);
          hint(event);
        },
        onDragLeave: (event: ReactDragEvent) => {
          if (!hasPayload(event)) return;
          event.stopPropagation();
          const depth = (dragDepth.current.get(targetDir) ?? 1) - 1;
          if (depth <= 0) {
            dragDepth.current.delete(targetDir);
            setDropHint((prev) => (prev?.target === targetDir ? null : prev));
          } else {
            dragDepth.current.set(targetDir, depth);
          }
        },
        onDrop: (event: ReactDragEvent) => {
          if (!hasPayload(event)) return;
          event.preventDefault();
          event.stopPropagation();
          dragDepth.current.delete(targetDir);
          setDropHint(null);
          const paths = decodeDragPayload(event.dataTransfer.getData(DRAG_MIME));
          if (paths) void performDrop(paths, targetDir, modsOf(event));
        }
      };
    },
    [dragPreviewMode, performDrop]
  );

  const dragSourceProps = useCallback(
    (fullPath: string, selected: boolean) => ({
      draggable: true,
      onDragStart: (event: ReactDragEvent) => {
        const paths =
          selected && selectedEntries.length > 1
            ? selectedEntries.map((entry) => joinLocal(pane.path, entry.name))
            : [fullPath];
        activeDragPaths = paths;
        event.dataTransfer.setData(DRAG_MIME, encodeDragPayload(paths));
        event.dataTransfer.effectAllowed = 'copyMove';
        if (paths.length > 1) {
          const chip = document.createElement('div');
          chip.className = 'drag-chip';
          chip.textContent = `${paths.length} items`;
          document.body.appendChild(chip);
          event.dataTransfer.setDragImage(chip, 12, 12);
          window.setTimeout(() => chip.remove(), 0);
        }
      },
      onDragEnd: () => {
        activeDragPaths = null;
        setDropHint(null);
      }
    }),
    [pane.path, selectedEntries]
  );

  const applyNavigate = useCallback(
    async (transcript: string) => {
      onChange({ ...pane, status: `Searching “${transcript}”…`, listening: null });
      let matches = fuzzyMatchEntries(visible, transcript);
      let matchNames = new Set(matches.map((m) => m.item.name));
      let bestPath: string | null = null;
      let bestKind: FileEntry['kind'] | null = null;
      let label = matches[0]?.item.name ?? null;

      if (matches[0]) {
        bestPath = joinLocal(pane.path, matches[0].item.name);
        bestKind = matches[0].item.kind;
      } else {
        const hits = await api().searchLocalShallow(pane.path, 2);
        const deep = fuzzyMatchHits(hits, transcript);
        matchNames = new Set(deep.map((m) => m.item.name));
        matches = deep.map((m) => ({
          item: { name: m.item.name, kind: m.item.kind, size: 0 },
          score: m.score
        }));
        if (deep[0]) {
          bestPath = deep[0].item.path;
          bestKind = deep[0].item.kind;
          label = deep[0].item.relative;
        }
      }

      if (!bestPath || !bestKind || !label) {
        onChange({ ...pane, matchNames, status: `No match for “${transcript}”`, listening: null });
        onLog(`[${stamp()}] navigate miss: ${transcript}`);
        return;
      }

      onChange({
        ...pane,
        ...exclusiveSelect(baseName(bestPath)),
        matchNames,
        status: `Navigate: ${label}`,
        listening: null
      });
      onLog(`[${stamp()}] navigate → ${label}`);
      const go = autoNavigate || window.confirm(`Go to “${label}?`);
      if (!go) return;
      if (bestKind === 'directory' || bestKind === 'symlink') await navigateTo(bestPath);
      else await navigateTo(parentLocal(bestPath));
    },
    [autoNavigate, navigateTo, onChange, onLog, pane, visible]
  );

  const applyAction = useCallback(
    async (transcript: string) => {
      const parsed = parseActionCommand(transcript);
      if (!parsed) return;
      const focusName = primarySelected(pane.selected);
      const selectedPath = focusName ? joinLocal(pane.path, focusName) : pane.path;
      try {
        switch (parsed.id) {
          case 'copy-path':
            await api().copyText(selectedPath);
            onLog(`[${stamp()}] copy path ${selectedPath}`);
            break;
          case 'copy-item':
            doCopyClip('copy');
            break;
          case 'cut-item':
            doCopyClip('cut');
            break;
          case 'paste':
            await doPaste();
            break;
          case 'delete':
            await doDelete();
            break;
          case 'rename':
            await doRename();
            break;
          case 'open-notepad':
            await api().openWith(selectedPath, 'notepad');
            onLog(`[${stamp()}] notepad ${selectedPath}`);
            break;
          case 'open-cursor':
            await api().openWith(selectedPath, 'cursor');
            onLog(`[${stamp()}] cursor ${selectedPath}`);
            break;
          case 'open-terminal':
            await openTerminalHere(pane.path);
            onLog(`[${stamp()}] terminal ${pane.path} (${terminalPrefs.launcher})`);
            break;
          case 'open-default':
            await api().openPath(selectedPath);
            onLog(`[${stamp()}] open ${selectedPath}`);
            break;
          case 'new-folder':
            await doNewFolder();
            break;
          case 'reveal':
            await api().showItemInFolder(selectedPath);
            break;
          case 'refresh':
            await refresh();
            break;
          default:
            onLog(`Unknown action: ${parsed.raw}`);
        }
        onChange({ ...pane, listening: null });
      } catch (error) {
        onLog(error instanceof Error ? error.message : String(error));
        onChange({ ...pane, listening: null });
      }
    },
    [
      doCopyClip,
      doDelete,
      doNewFolder,
      doPaste,
      doRename,
      onChange,
      onLog,
      openTerminalHere,
      pane,
      refresh,
      terminalPrefs.launcher
    ]
  );

  const cancelListening = useCallback(
    (reason = 'cancelled') => {
      clearVoiceLimit();
      pressRef.current = null;
      recorderRef.current?.cancel();
      recorderRef.current = null;
      setVoicePhase('idle');
      onChange({ ...pane, listening: null, status: pane.path });
      bus(`${reason}`);
    },
    [bus, clearVoiceLimit, onChange, pane]
  );

  const finishListening = useCallback(
    async (mode: VoiceMode) => {
      clearVoiceLimit();
      pressRef.current = null;
      const recorder = recorderRef.current;
      recorderRef.current = null;
      if (!recorder) {
        setVoicePhase('idle');
        onChange({ ...pane, listening: null, status: pane.path });
        return;
      }
      const samples = await recorder.stop();
      if (!samples || isMostlySilence(samples, speechSettings.silenceRmsThreshold)) {
        setVoicePhase('idle');
        onChange({ ...pane, listening: null, status: 'No speech detected' });
        bus(`${mode}: no speech detected`);
        return;
      }
      try {
        setVoicePhase('transcribing');
        onChange({ ...pane, listening: mode, status: `Transcribing (${speechSettings.engine})…` });
        bus(`${mode}: transcribing (${speechSettings.engine})…`);
        const result = await speech.transcribe(samples, speechSettings, (progress) => {
          if (progress.kind === 'loading') {
            const pct = progress.progress == null ? '…' : `${Math.round(progress.progress)}%`;
            onChange({ ...pane, listening: mode, status: `Loading model ${pct}` });
            bus(`${mode}: loading model ${pct}`);
          } else {
            bus(progress.message);
          }
        });
        bus(`${mode}: “${result.text}” (${result.elapsedMs}ms · ${result.engine})`);
        setVoicePhase('idle');
        if (mode === 'navigate') await applyNavigate(result.text);
        else await applyAction(result.text);
      } catch (error) {
        setVoicePhase('idle');
        onChange({ ...pane, listening: null, status: pane.path });
        bus(error instanceof Error ? error.message : String(error));
      }
    },
    [applyAction, applyNavigate, bus, clearVoiceLimit, onChange, pane, speechSettings]
  );

  const startListening = useCallback(
    async (mode: VoiceMode): Promise<boolean> => {
      if (pane.listening || voicePhase !== 'idle' || pendingStartRef.current) return false;
      const work = (async () => {
        const recorder = new VoiceRecorder();
        try {
          await recorder.start();
        } catch (error) {
          bus(`mic unavailable: ${error instanceof Error ? error.message : String(error)}`);
          return false;
        }
        recorderRef.current = recorder;
        setVoicePhase('listening');
        onChange({ ...pane, listening: mode, status: `Listening (${mode})…` });
        bus(`${mode}: listening… (click again or release hold to stop · Esc cancel)`);
        clearVoiceLimit();
        limitTimerRef.current = window.setTimeout(() => {
          void finishListening(mode);
        }, Math.max(3, speechSettings.maxUtteranceSeconds) * 1000);
        return true;
      })();
      pendingStartRef.current = work;
      try {
        return await work;
      } finally {
        if (pendingStartRef.current === work) pendingStartRef.current = null;
      }
    },
    [
      bus,
      clearVoiceLimit,
      finishListening,
      onChange,
      pane,
      speechSettings.maxUtteranceSeconds,
      voicePhase
    ]
  );

  const toggleJewel = useCallback(
    async (mode: VoiceMode) => {
      onActivate();
      if (speechSettings.engine === 'demo') {
        setVoicePhase('transcribing');
        onChange({ ...pane, listening: mode, status: `Demo (${mode})…` });
        bus(`${mode}: demo…`);
        try {
          const result = await speech.transcribe(new Float32Array(0), speechSettings, undefined, demoText);
          bus(`${mode}: “${result.text}” (demo)`);
          setVoicePhase('idle');
          if (mode === 'navigate') await applyNavigate(result.text);
          else await applyAction(result.text);
        } catch (error) {
          setVoicePhase('idle');
          onChange({ ...pane, listening: null });
          bus(error instanceof Error ? error.message : String(error));
        }
        return;
      }

      if (pane.listening === mode && recorderRef.current) {
        await finishListening(mode);
        return;
      }
      if (pane.listening || voicePhase !== 'idle') return;
      await startListening(mode);
    },
    [
      applyAction,
      applyNavigate,
      bus,
      demoText,
      finishListening,
      onActivate,
      onChange,
      pane,
      speechSettings,
      startListening,
      voicePhase
    ]
  );

  const jewelPointerDown = useCallback(
    (mode: VoiceMode, event: ReactPointerEvent<HTMLButtonElement>) => {
      onActivate();
      event.preventDefault();
      event.currentTarget.setPointerCapture(event.pointerId);
      if (speechSettings.engine === 'demo') {
        pressRef.current = null;
        void toggleJewel(mode);
        return;
      }
      if (pane.listening === mode) {
        pressRef.current = { mode, at: performance.now(), releaseWillStop: true };
        return;
      }
      if (pane.listening || voicePhase !== 'idle') return;
      pressRef.current = { mode, at: performance.now(), releaseWillStop: false };
      void startListening(mode);
    },
    [onActivate, pane.listening, speechSettings.engine, startListening, toggleJewel, voicePhase]
  );

  const jewelPointerUp = useCallback(
    (mode: VoiceMode) => {
      void (async () => {
        if (pendingStartRef.current) await pendingStartRef.current;
        const press = pressRef.current;
        pressRef.current = null;
        if (speechSettings.engine === 'demo') return;
        if (!press || press.mode !== mode) return;
        if (!recorderRef.current) return;
        const heldMs = performance.now() - press.at;
        if (shouldStopJewelOnRelease({ releaseWillStop: press.releaseWillStop, heldMs })) {
          await finishListening(mode);
        }
      })();
    },
    [finishListening, speechSettings.engine]
  );

  useEffect(() => {
    if (voicePhase !== 'listening' || !pane.listening) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        cancelListening('listening cancelled');
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [cancelListening, pane.listening, voicePhase]);

  useEffect(() => () => clearVoiceLimit(), [clearVoiceLimit]);

  useEffect(() => {
    if (!active) {
      onRegisterCommands(null);
      return;
    }
    onRegisterCommands({
      refresh: () => void refresh(),
      editPath: openPathEdit,
      newFolder: () => void doNewFolder(),
      newFile: () => void doNewFile(),
      rename: () => void doRename(),
      delete: () => void doDelete(),
      copy: () => doCopyClip('copy'),
      cut: () => doCopyClip('cut'),
      paste: () => void doPaste(),
      copyToOther: () => void transferToOther('copy'),
      moveToOther: () => void transferToOther('move'),
      copyPath: () => void api().copyText(pane.path).then(() => onLog(`[${stamp()}] copy path ${pane.path}`)),
      open: () => {
        const sel = requireSelection();
        if (!sel) return;
        if (sel.kind === 'file') void onOpenFile(sel.path, sel.name);
        else void api().openPath(sel.path);
      },
      openNotepad: () => {
        const sel = requireSelection();
        if (sel) void api().openWith(sel.path, 'notepad');
      },
      openTerminal: () =>
        void runReported(
          'Open terminal',
          async () => {
            await openTerminalHere(pane.path);
            onLog(`[${stamp()}] terminal ${pane.path} (${terminalPrefs.launcher})`);
          },
          onLog
        ),
      reveal: () => {
        const focusName = primarySelected(pane.selected);
        const target = focusName ? joinLocal(pane.path, focusName) : pane.path;
        void api().showItemInFolder(target);
      },
      selectAllVisible: () => setSelection(selectAll(visibleNames)),
      parent: () => void navigateTo(parentLocal(pane.path)),
      back: () => void goBack(),
      forward: () => void goForward(),
      navigateFuzzy: (query: string) => void applyNavigate(query),
      voiceNavigate: () => void toggleJewel('navigate'),
      voiceAction: () => void toggleJewel('action'),
      openItem: () => {
        const sel = requireSelection();
        if (!sel) return;
        if (sel.kind === 'directory' || sel.kind === 'symlink') void navigateTo(sel.path);
        else void runReported(`Open “${sel.name}”`, () => onOpenFile(sel.path, sel.name), onLog);
      },
      openCursor: () => {
        const sel = requireSelection();
        if (sel) void runReported(`Open “${sel.name}” with Cursor`, () => api().openWith(sel.path, 'cursor'), onLog);
      },
      copyItemPath: () => {
        const sel = requireSelection();
        if (!sel) return;
        void runReported(
          'Copy path',
          async () => {
            await api().copyText(sel.path);
            onLog(`[${stamp()}] copy path ${sel.path}`);
          },
          onLog
        );
      },
      terminalItem: () => {
        const sel = requireSelection();
        const dir = sel && sel.kind !== 'file' ? sel.path : pane.path;
        void runReported(
          'Open terminal',
          async () => {
            await openTerminalHere(dir);
            onLog(`[${stamp()}] terminal ${dir} (${terminalPrefs.launcher})`);
          },
          onLog
        );
      },
      selectedItemPath: () => requireSelection()?.path ?? null
    });
    return () => onRegisterCommands(null);
  }, [
    active,
    applyNavigate,
    doCopyClip,
    doDelete,
    doNewFolder,
    doPaste,
    doRename,
    goBack,
    goForward,
    navigateTo,
    onLog,
    onOpenFile,
    onRegisterCommands,
    openPathEdit,
    openTerminalHere,
    pane.path,
    pane.selected,
    refresh,
    requireSelection,
    setSelection,
    terminalPrefs.launcher,
    toggleJewel,
    transferToOther,
    visibleNames
  ]);

  return (
    <section className={`pane${active ? ' active' : ''}`} onMouseDown={onActivate}>
      <div className="pane-head">
        <div className="pane-head-row">
          <div
            className={`pane-head-path${editingPath ? ' editing' : ''}`}
            style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}
          >
            <span className={`badge${active ? ' active' : ' idle'}`} title={active ? 'Active pane' : 'Other pane'}>
              {active ? <span className="pulse" /> : <span className="pulse" style={{ background: '#64748b', animation: 'none' }} />}
              {active ? 'Active' : 'Idle'}
            </span>
            {editingPath ? (
              <div className={`path-edit${pathError ? ' invalid' : ''}`}>
                <Icon name="corner-down-left" />
                <input
                  ref={attachPathInput}
                  value={pathDraft ?? ''}
                  onChange={(event) => {
                    setPathDraft(event.target.value);
                    if (pathError) setPathError(null);
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault();
                      if (!event.nativeEvent.isComposing) void commitPathEdit();
                      return;
                    }
                    if (event.key === 'Escape') {
                      event.preventDefault();
                      event.stopPropagation();
                      closePathEdit();
                    }
                  }}
                  onBlur={closePathEdit}
                  spellCheck={false}
                  autoCorrect="off"
                  autoCapitalize="off"
                  placeholder="Type or paste a folder path…"
                  aria-label="Pane path"
                  aria-invalid={pathError ? true : undefined}
                />
                {pathError ? (
                  <span className="path-edit-error" role="alert" title={pathError}>
                    {pathError}
                  </span>
                ) : (
                  <span className="kbd">Enter</span>
                )}
                <button
                  type="button"
                  className="path-edit-copy"
                  title="Copy this path"
                  aria-label="Copy this path"
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={copyPathDraft}
                >
                  <Icon name="copy" />
                </button>
              </div>
            ) : (
              <nav className="breadcrumbs" aria-label={active ? 'Active pane path' : 'Other pane path'}>
                {driveRoot ? (
                  <DrivePicker currentRoot={driveRoot} onSelect={(root) => void navigateTo(root)} />
                ) : null}
                {pathCrumbs.map((crumb, index) => (
                  <span key={crumb.path}>
                    {driveRoot || index > 0 ? <span className="crumb-sep">/</span> : null}
                    <button
                      type="button"
                      className={`crumb${index === pathCrumbs.length - 1 ? ' current' : ''}${dropHint?.target === crumb.path ? ' drop-target' : ''}`}
                      {...dropTargetProps(crumb.path)}
                      onClick={() => void navigateTo(crumb.path)}
                    >
                      {crumb.label}
                    </button>
                  </span>
                ))}
              </nav>
            )}
          </div>
          <div className="pane-pills">
            <button
              type="button"
              className={`pill path-pill${editingPath ? ' lit' : ''}`}
              title={
                editingPath
                  ? 'Go to this path (Enter) — Esc or a click outside cancels'
                  : 'Edit path (Ctrl+L) — type or paste a folder, Enter to go, Esc to cancel'
              }
              aria-label={editingPath ? 'Go to typed path' : 'Edit pane path'}
              aria-pressed={editingPath}
              onMouseDown={(event) => {
                if (editingPath) event.preventDefault();
              }}
              onClick={() => (editingPath ? void commitPathEdit() : openPathEdit())}
            >
              <Icon name="corner-down-left" />
            </button>
            <button
              type="button"
              className="pill"
              title="Refresh this pane"
              aria-label="Refresh this pane"
              onClick={() => void refresh()}
            >
              <Icon name="refresh" />
            </button>
            <button
              type="button"
              className="pill"
              title={`Terminal here (${terminalPrefs.launcher})`}
              onClick={() => void openTerminalHere(pane.path)}
            >
              <Icon name="terminal" />
            </button>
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
            <button
              type="button"
              className={`pill${maximized ? ' lit' : ''}`}
              title={maximized ? 'Restore split' : 'Maximize pane'}
              aria-pressed={maximized}
              onClick={onToggleMaximize}
            >
              <Icon name={maximized ? 'restore' : 'maximize'} />
            </button>
            <div className="jewels">
              <button
                type="button"
                className={`jewel nav${pane.listening === 'navigate' ? ` ${voicePhase === 'transcribing' ? 'transcribing' : 'listening'}` : ''}`}
                title="Navigate: click to toggle, hold to talk, Esc cancel"
                aria-label="Navigate voice"
                aria-pressed={pane.listening === 'navigate'}
                onPointerDown={(e) => jewelPointerDown('navigate', e)}
                onPointerUp={() => jewelPointerUp('navigate')}
                onPointerCancel={() => jewelPointerUp('navigate')}
                onClick={(e) => e.preventDefault()}
              >
                <Icon name="mic" />
              </button>
              <button
                type="button"
                className={`jewel act${pane.listening === 'action' ? ` ${voicePhase === 'transcribing' ? 'transcribing' : 'listening'}` : ''}`}
                title="Action: click to toggle, hold to talk, Esc cancel"
                aria-label="Action voice"
                aria-pressed={pane.listening === 'action'}
                onPointerDown={(e) => jewelPointerDown('action', e)}
                onPointerUp={() => jewelPointerUp('action')}
                onPointerCancel={() => jewelPointerUp('action')}
                onClick={(e) => e.preventDefault()}
              >
                <Icon name="spark" />
              </button>
            </div>
          </div>
        </div>
        <div className="filter-row">
          <div className="filter">
            <Icon name="sessions" />
            <input
              ref={filterInputRef}
              value={pane.filter}
              onChange={(e) => onChange({ ...pane, filter: e.target.value })}
              placeholder="Filter current view…"
              aria-label="Filter"
            />
            {pane.filter ? (
              <button
                type="button"
                className="filter-clear"
                title="Clear filter"
                aria-label="Clear filter"
                onClick={() => {
                  onChange({ ...pane, filter: '' });
                  filterInputRef.current?.focus();
                }}
              >
                <Icon name="x" />
              </button>
            ) : null}
          </div>
          <div className="view-toggle" role="group" aria-label="Listing view">
            {(
              [
                ['details', 'list', 'Details'],
                ['icons', 'grid', 'Icons'],
                ['thumbnails', 'image', 'Thumbnails']
              ] as const
            ).map(([mode, icon, label]) => (
              <button
                key={mode}
                type="button"
                className={`view-btn${pane.viewMode === mode ? ' active' : ''}`}
                title={`${label}${mode !== 'details' ? ' · Ctrl+wheel zoom' : ''}`}
                aria-pressed={pane.viewMode === mode}
                onClick={() => {
                  const next = { ...pane, viewMode: mode };
                  onChange(next);
                  persistListing(side, next);
                }}
              >
                <Icon name={icon} />
              </button>
            ))}
          </div>
        </div>
      </div>
      {pane.viewMode === 'details' ? (
        <div className="entry-heading">
          {(
            [
              ['name', 'Name', 'left'],
              ['size', 'Size', 'right'],
              ['modified', 'Modified', 'right']
            ] as const
          ).map(([key, label, align]) => {
            const activeSort = pane.sortKey === key;
            const marker = activeSort ? (pane.sortDir === 'asc' ? ' ▲' : ' ▼') : '';
            return (
              <button
                key={key}
                type="button"
                className={`sort-head${activeSort ? ' active' : ''}`}
                style={{ textAlign: align }}
                aria-pressed={activeSort}
                title={`Sort by ${label}`}
                onClick={() => {
                  const nextSort = nextSortState(pane.sortKey, pane.sortDir, key);
                  const next = { ...pane, ...nextSort };
                  onChange(next);
                  persistListing(side, next);
                }}
              >
                {label}
                {marker}
              </button>
            );
          })}
        </div>
      ) : null}
      <div
        className={`listing listing-${pane.viewMode}${dropHint?.target === pane.path ? ' drop-target' : ''}`}
        {...dropTargetProps(pane.path)}
        style={
          pane.viewMode === 'details'
            ? undefined
            : ({
                '--tile-size': `${pane.viewMode === 'thumbnails' ? thumbPixelSize(pane.viewScale) : iconPixelSize(pane.viewScale)}px`
              } as CSSProperties)
        }
        onContextMenu={(event) => {
          // Empty space (or the ".." row): folder-level actions, nothing selected.
          event.preventDefault();
          if (pane.selected.length) setSelection(emptySelection());
          showMenu('background');
        }}
        onWheel={(event) => {
          if (!(event.ctrlKey || event.metaKey)) return;
          event.preventDefault();
          const nextScale = stepViewScale(pane.viewScale, event.deltaY < 0 ? 1 : -1);
          if (nextScale === pane.viewScale) return;
          const nextMode = pane.viewMode === 'details' ? 'icons' : pane.viewMode;
          const next = { ...pane, viewMode: nextMode, viewScale: nextScale };
          onChange(next);
          persistListing(side, next);
        }}
      >
        <button
          type="button"
          className={`${pane.viewMode === 'details' ? 'entry' : 'tile'}${dropHint?.target === parentLocal(pane.path) ? ' drop-target' : ''}`}
          {...dropTargetProps(parentLocal(pane.path))}
          onDoubleClick={() => void navigateTo(parentLocal(pane.path))}
        >
          {pane.viewMode === 'details' ? (
            <>
              <span className="name dir">
                <Icon name="level-up" />
                ..
              </span>
              <span className="meta">—</span>
              <span className="meta">—</span>
            </>
          ) : (
            <>
              <span className="tile-fallback" style={{ width: 'var(--tile-size)', height: 'var(--tile-size)' }}>
                <Icon name="level-up" />
              </span>
              <span className="tile-label">..</span>
            </>
          )}
        </button>
        {visible.map((entry) => {
          const selected = selectedSet.has(entry.name);
          const match = pane.matchNames.has(entry.name);
          const kindIcon = entry.kind === 'directory' ? 'folder' : entry.kind === 'symlink' ? 'link' : 'file';
          const fullPath = joinLocal(pane.path, entry.name);
          const onEntryContextMenu = (event: ReactMouseEvent) => {
            event.preventDefault();
            event.stopPropagation();
            if (!selected) setSelection(exclusiveSelect(entry.name));
            showMenu(entry.kind, entry.name);
          };
          const onEntryClick = (event: ReactMouseEvent) => {
            selectEntry(entry.name, {
              ctrl: event.ctrlKey || event.metaKey,
              shift: event.shiftKey
            });
          };
          const openEntry = () => {
            if (entry.kind === 'directory' || entry.kind === 'symlink') {
              void navigateTo(fullPath);
            } else {
              void onOpenFile(fullPath, entry.name);
            }
          };
          if (pane.viewMode === 'details') {
            return (
              <button
                key={entry.name}
                type="button"
                className={`entry${selected ? ' selected' : ''}${match ? ' match' : ''}${dropHint?.target === fullPath ? ' drop-target' : ''}`}
                {...dragSourceProps(fullPath, selected)}
                {...(entry.kind !== 'file' ? dropTargetProps(fullPath) : {})}
                onClick={onEntryClick}
                onDoubleClick={openEntry}
                onContextMenu={onEntryContextMenu}
              >
                <span className={`name${entry.kind === 'directory' ? ' dir' : ''}`}>
                  <Icon name={kindIcon} />
                  {entry.name}
                </span>
                <span className="meta">{formatSize(entry)}</span>
                <span className="meta">{formatModified(entry.modified)}</span>
              </button>
            );
          }
          const edge =
            pane.viewMode === 'thumbnails' ? thumbPixelSize(pane.viewScale) : iconPixelSize(pane.viewScale);
          return (
            <button
              key={entry.name}
              type="button"
              className={`tile${selected ? ' selected' : ''}${match ? ' match' : ''}${dropHint?.target === fullPath ? ' drop-target' : ''}`}
              {...dragSourceProps(fullPath, selected)}
              {...(entry.kind !== 'file' ? dropTargetProps(fullPath) : {})}
              title={`${entry.name}\n${formatSize(entry)}`}
              onClick={onEntryClick}
              onDoubleClick={openEntry}
              onContextMenu={onEntryContextMenu}
            >
              {pane.viewMode === 'thumbnails' && isThumbnailCandidate(entry.name, entry.size, entry.kind) ? (
                <EntryThumbnail
                  path={fullPath}
                  name={entry.name}
                  size={entry.size}
                  kind={entry.kind}
                  edge={edge}
                  fallbackIcon={kindIcon}
                />
              ) : (
                <span className="tile-fallback" style={{ width: edge, height: edge }}>
                  <Icon name={kindIcon} />
                </span>
              )}
              <span className={`tile-label${entry.kind === 'directory' ? ' dir' : ''}`}>{entry.name}</span>
            </button>
          );
        })}
      </div>
      <div className="pane-footer">
        {dropHint ? (
          <span className="drop-hint">
            {dropHint.mode === 'copy' ? 'Copy' : 'Move'} → {dropHint.target}
          </span>
        ) : null}
        <span>
          {selectedEntries.length === 0 ? (
            'No selection'
          ) : selectedEntries.length === 1 ? (
            <>
              <em style={{ color: 'var(--accent)', fontStyle: 'normal' }}>1</em> selected ·{' '}
              {selectedEntries[0]!.name}
            </>
          ) : (
            <>
              <em style={{ color: 'var(--accent)', fontStyle: 'normal' }}>{selectedEntries.length}</em> selected
            </>
          )}
        </span>
        <span>
          {dirs} folders, {files} files
        </span>
      </div>
    </section>
  );
}

function looksLikeAbsolutePath(query: string): boolean {
  if (query === '~' || query.startsWith('~/') || query.startsWith('~\\')) return true;
  if (/^[a-zA-Z]:[\\/]/.test(query)) return true;
  if (query.startsWith('\\\\') || query.startsWith('/')) return true;
  return false;
}

/** Single seeding rule for a preview target, so every writer agrees on size/modified. */
function previewTargetFor(pane: PaneState, name: string): PreviewTarget {
  const entry = pane.entries.find((item) => item.name === name);
  return { path: joinLocal(pane.path, name), name, size: entry?.size ?? 0, modified: entry?.modified };
}

function App() {
  const [left, setLeft] = useState<PaneState | null>(null);
  const [right, setRight] = useState<PaneState | null>(null);
  const [active, setActive] = useState<'left' | 'right'>('left');
  const [showHidden, setShowHidden] = useState(false);
  const [autoNavigate, setAutoNavigate] = useState(true);
  const [theme, setTheme] = useState<ThemeId>(() => loadStoredTheme());
  const [jumpQuery, setJumpQuery] = useState('');
  const [demoText, setDemoText] = useState('zerogfileman');
  const [speechSettings, setSpeechSettings] = useState<SpeechSettings>(() => loadStoredSpeechSettings());
  const [terminalPrefs, setTerminalPrefs] = useState<TerminalPrefs>(() => loadStoredTerminalPrefs());
  const [speechSettingsOpen, setSpeechSettingsOpen] = useState(false);
  const [speechKeyDraft, setSpeechKeyDraft] = useState('');
  const [speechKeyStatus, setSpeechKeyStatus] = useState<SpeechApiKeyStatus>({
    stored: false,
    encryptionAvailable: true,
    sessionOnly: false
  });
  const [clipboard, setClipboard] = useState<FileClip | null>(null);
  const [favorites, setFavorites] = useState<Favorite[]>([]);
  const [workspaceLayout, setWorkspaceLayout] = useState<WorkspaceLayoutState>(() =>
    loadStoredWorkspaceLayout()
  );
  const [previewTarget, setPreviewTarget] = useState<PreviewTarget | null>(() => {
    const path = loadStoredPreviewPath();
    return path ? { path, name: baseName(path), size: 0 } : null;
  });
  const [transcriptDrawer, setTranscriptDrawer] = useState<TranscriptDrawerState>(() =>
    loadStoredTranscriptDrawer()
  );
  const [log, setLog] = useState<string[]>([`[${stamp()}] ZeroG FileMan ready · dual commander`]);
  const [update, setUpdate] = useState<UpdateState | null>(null);
  const [dismissedUpdate, setDismissedUpdate] = useState<string | null>(null);
  const [updateAsked, setUpdateAsked] = useState(false);
  const [updateSettings, setUpdateSettings] = useState<UpdateSettings>(() => loadStoredUpdateSettings());
  const [fileAppPrefs, setFileAppPrefs] = useState<FileAppPrefs>(() => loadStoredFileAppPrefs());
  const [detectedApps, setDetectedApps] = useState<DetectedApp[]>([]);
  const [appDraft, setAppDraft] = useState({ name: '', command: '', args: '{file}', extensions: '' });
  const { askText, dialog: textDialog } = useTextDialog();
  const startupCheckDone = useRef(false);
  const leftCommands = useRef<PaneCommands | null>(null);
  const rightCommands = useRef<PaneCommands | null>(null);
  const jumpInputRef = useRef<HTMLInputElement | null>(null);
  const workspaceRef = useRef<HTMLElement | null>(null);
  const dragRef = useRef<{ start: number; ratio: number; vertical: boolean } | null>(null);
  const transcriptResizeRef = useRef<{ startY: number; startHeight: number } | null>(null);
  const followPreviewRef = useRef<string | null>(null);
  const prevRightSlotRef = useRef<RightSlot>(workspaceLayout.rightSlot);

  const updateWorkspaceLayout = useCallback((next: WorkspaceLayoutState) => {
    setWorkspaceLayout(next);
    storeWorkspaceLayout(next);
  }, []);

  const updatePreviewTarget = useCallback((target: PreviewTarget | null) => {
    setPreviewTarget(target);
    storeStoredPreviewPath(target?.path ?? null);
  }, []);

  const setSlot = useCallback(
    (slot: RightSlot, target?: PreviewTarget | null) => {
      updateWorkspaceLayout(setRightSlot(workspaceLayout, slot));
      if (slot === 'closed' && active === 'right') setActive('left');
      if (slot === 'preview') {
        if (target !== undefined) {
          updatePreviewTarget(target);
          return;
        }
        if (left) {
          const name = primarySelected(left.selected);
          if (name && left.entries.some((item) => item.name === name)) {
            updatePreviewTarget(previewTargetFor(left, name));
            return;
          }
        }
        // No usable seed: clear rather than leaving a stale target behind.
        updatePreviewTarget(null);
      }
    },
    [active, left, updatePreviewTarget, updateWorkspaceLayout, workspaceLayout]
  );

  const updateTranscriptDrawer = useCallback((patch: Partial<TranscriptDrawerState>) => {
    setTranscriptDrawer((prev) => {
      const next = {
        collapsed: patch.collapsed ?? prev.collapsed,
        height: clampTranscriptHeight(patch.height ?? prev.height)
      };
      storeTranscriptDrawer(next);
      return next;
    });
  }, []);

  const pushLog = useCallback((message: string) => {
    setLog((prev) => [...prev.slice(-40), message]);
  }, []);

  const updateSpeech = useCallback((patch: Partial<SpeechSettings>) => {
    setSpeechSettings((prev) => {
      const next = { ...prev, ...patch };
      storeSpeechSettings(next);
      return next;
    });
  }, []);

  const updateTerminalPrefs = useCallback((patch: Partial<TerminalPrefs>) => {
    setTerminalPrefs((prev) => {
      const next = { ...prev, ...patch };
      storeTerminalPrefs(next);
      return next;
    });
  }, []);

  const updateUpdateSettings = useCallback((patch: Partial<UpdateSettings>) => {
    setUpdateSettings((prev) => {
      const next = { ...prev, ...patch };
      storeUpdateSettings(next);
      return next;
    });
  }, []);

  const updateFileApps = useCallback((patch: Partial<FileAppPrefs>) => {
    setFileAppPrefs((prev) => {
      const next = parseFileAppPrefs({ ...prev, ...patch });
      storeFileAppPrefs(next);
      return next;
    });
  }, []);

  const rescanApps = useCallback(() => {
    void api()
      .detectFileApps(fileAppPrefs.appsRoot)
      .then(setDetectedApps)
      .catch((error) => pushLog(`App scan failed: ${describeError(error)}`));
  }, [fileAppPrefs.appsRoot, pushLog]);

  useEffect(() => {
    rescanApps();
  }, [rescanApps]);

  const detectedFileApps = useMemo(() => detectedApps.map(detectedFileApp), [detectedApps]);

  const launchApp = useCallback(async (app: FileApp, path: string) => {
    if (app.kind === 'builtin') {
      await api().openWith(path, app.id);
      return;
    }
    if (!app.launch) throw new Error(`${app.name} has no launch command.`);
    await api().openWithApp({
      filePath: path,
      command: app.launch.command,
      args: resolveAppArgs(app.launch.args, path),
      cwd: app.launch.cwd
    });
  }, []);

  const openFile = useCallback(
    async (path: string, name: string) => {
      const app = resolveDefaultApp(name, detectedFileApps, fileAppPrefs);
      if (!app) {
        await api().openPath(path);
        return;
      }
      await launchApp(app, path);
    },
    [detectedFileApps, fileAppPrefs, launchApp]
  );

  const openWithFor = useCallback(
    (name: string) => {
      const ext = fileExtension(name);
      return ext ? appsForExtension(ext, detectedFileApps, fileAppPrefs) : [];
    },
    [detectedFileApps, fileAppPrefs]
  );

  const addCustomApp = useCallback(() => {
    const name = appDraft.name.trim();
    const command = appDraft.command.trim();
    const extensions = parseExtensionList(appDraft.extensions);
    if (!name || !command) {
      pushLog('App needs a name and an executable path.');
      return;
    }
    if (!extensions.length) {
      pushLog('App needs at least one extension (e.g. md, markdown).');
      return;
    }
    const base = `custom:${name.toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'app'}`;
    let id = base;
    for (let n = 2; fileAppPrefs.customApps.some((app) => app.id === id); n += 1) id = `${base}-${n}`;
    updateFileApps({
      customApps: [...fileAppPrefs.customApps, { id, name, command, args: appDraft.args.trim() || '{file}', extensions }]
    });
    setAppDraft({ name: '', command: '', args: '{file}', extensions: '' });
    pushLog(`[${stamp()}] added app ${name} (${extensions.join(' ')})`);
  }, [appDraft, fileAppPrefs.customApps, pushLog, updateFileApps]);

  const removeCustomApp = useCallback(
    (id: string) => {
      updateFileApps({
        customApps: fileAppPrefs.customApps.filter((app) => app.id !== id),
        defaults: Object.fromEntries(Object.entries(fileAppPrefs.defaults).filter(([, value]) => value !== id))
      });
    },
    [fileAppPrefs.customApps, fileAppPrefs.defaults, updateFileApps]
  );

  const checkForUpdatesNow = useCallback(() => {
    setUpdateAsked(true);
    void api().checkForUpdates().catch((error) => pushLog(error instanceof Error ? error.message : String(error)));
  }, [pushLog]);

  const closeUpdatePrompt = useCallback(() => {
    if (update && 'version' in update) setDismissedUpdate(update.version);
    setUpdateAsked(false);
  }, [update]);

  useEffect(() => {
    applyTheme(theme);
    storeTheme(theme);
  }, [theme]);

  useEffect(() => {
    void api()
      .speechApiKeyStatus()
      .then(setSpeechKeyStatus)
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    void api().updateState().then(setUpdate).catch(() => undefined);
    return api().onUpdateState(setUpdate);
  }, []);

  useEffect(() => {
    if (startupCheckDone.current || !updateSettings.checkOnStartup) return;
    const timer = window.setTimeout(() => {
      startupCheckDone.current = true;
      void api().checkForUpdates().catch(() => undefined);
    }, 8000);
    return () => window.clearTimeout(timer);
  }, [updateSettings.checkOnStartup]);

  const cmds = () => (active === 'left' ? leftCommands.current : rightCommands.current);

  const activeListingPane = useCallback((): PaneState | null => {
    if (active === 'left') return left;
    return workspaceLayout.rightSlot === 'browse' ? right : null;
  }, [active, left, right, workspaceLayout.rightSlot]);

  const focusJump = useCallback(() => {
    jumpInputRef.current?.focus();
    jumpInputRef.current?.select();
  }, []);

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

  const addCurrentFavorite = useCallback(async (path?: string) => {
    const target = path ?? activeListingPane()?.path;
    if (!target) return;
    try {
      const next = await api().addFavorite(target);
      setFavorites(next);
      pushLog(`[${stamp()}] favorite + ${target}`);
    } catch (error) {
      pushLog(error instanceof Error ? error.message : String(error));
    }
  }, [activeListingPane, pushLog]);

  const removeFavoriteChip = useCallback(
    async (path: string) => {
      try {
        const next = await api().removeFavorite(path);
        setFavorites(next);
        pushLog(`[${stamp()}] favorite − ${path}`);
      } catch (error) {
        pushLog(error instanceof Error ? error.message : String(error));
      }
    },
    [pushLog]
  );

  const renameFavoriteChip = useCallback(
    async (favorite: Favorite) => {
      const label = await askText({ title: 'Favorite name', defaultValue: favorite.label });
      if (label === null || label === favorite.label) return;
      try {
        const next = await api().renameFavorite(favorite.path, label);
        setFavorites(next);
        pushLog(`[${stamp()}] favorite renamed ${favorite.path} → ${label}`);
      } catch (error) {
        pushLog(error instanceof Error ? error.message : String(error));
      }
    },
    [askText, pushLog]
  );

  const refreshSide = useCallback((side: 'left' | 'right') => {
    const setter = side === 'left' ? setLeft : setRight;
    setter((prev) => {
      if (!prev) return prev;
      void loadPane(prev.path).then((next) => setter({ ...prev, ...next, status: `Refreshed ${next.path}` }));
      return prev;
    });
  }, []);

  useEffect(() => {
    void (async () => {
      try {
        const home = await api().homeDirectory();
        const development = joinLocal(home, 'Documents\\development');
        let leftPath = home;
        try {
          await api().listLocalDirectory(development);
          leftPath = development;
        } catch {
          /* home */
        }
        const [l, r, favs] = await Promise.all([
          loadPane(leftPath),
          loadPane(home),
          api().listFavorites()
        ]);
        const leftHist = initialHistory(l.path);
        const rightHist = initialHistory(r.path);
        const listing = loadStoredListingPrefs();
        setFavorites(favs);
        setLeft({
          ...l,
          ...leftHist,
          ...emptySelection(),
          matchNames: new Set(),
          status: l.path,
          listening: null,
          filter: '',
          viewMode: listing.left.mode,
          viewScale: listing.left.scale,
          sortKey: listing.left.sortKey,
          sortDir: listing.left.sortDir
        });
        setRight({
          ...r,
          ...rightHist,
          ...emptySelection(),
          matchNames: new Set(),
          status: r.path,
          listening: null,
          filter: '',
          viewMode: listing.right.mode,
          viewScale: listing.right.scale,
          sortKey: listing.right.sortKey,
          sortDir: listing.right.sortDir
        });
        pushLog(`[${stamp()}] Panes: ${l.path} | ${r.path}`);
      } catch (error) {
        pushLog(error instanceof Error ? error.message : String(error));
      }
    })();
  }, [pushLog]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        focusJump();
        return;
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'd') {
        event.preventDefault();
        void addCurrentFavorite();
        return;
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'l') {
        event.preventDefault();
        cmds()?.editPath();
        return;
      }
      const target = event.target as HTMLElement | null;
      const typing =
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable);
      if (typing) return;
      const c = cmds();
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'a') {
        event.preventDefault();
        c?.selectAllVisible();
        return;
      }
      if (event.key === 'Tab') {
        event.preventDefault();
        setActive((side) => {
          if (side === 'left') return workspaceLayout.rightSlot === 'closed' ? 'left' : 'right';
          return 'left';
        });
        return;
      }
      if (event.altKey && event.key === 'ArrowLeft') {
        event.preventDefault();
        c?.back();
        return;
      }
      if (event.altKey && event.key === 'ArrowRight') {
        event.preventDefault();
        c?.forward();
        return;
      }
      if (event.altKey && event.key === 'ArrowUp') {
        event.preventDefault();
        c?.parent();
        return;
      }
      if (event.key === 'F2') {
        event.preventDefault();
        c?.rename();
        return;
      }
      if (event.key === 'F5') {
        event.preventDefault();
        if (!activeListingPane()) {
          pushLog('No listing pane is active.');
          return;
        }
        c?.copyToOther();
        return;
      }
      if (event.key === 'F6') {
        event.preventDefault();
        if (!activeListingPane()) {
          pushLog('No listing pane is active.');
          return;
        }
        c?.moveToOther();
        return;
      }
      if (event.key === 'F7') {
        event.preventDefault();
        c?.newFolder();
        return;
      }
      if ((event.ctrlKey || event.metaKey) && event.key === 'n' && !event.shiftKey) {
        event.preventDefault();
        c?.newFile();
        return;
      }
      if (event.key === 'Delete') {
        event.preventDefault();
        c?.delete();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [active, activeListingPane, addCurrentFavorite, focusJump, pushLog, workspaceLayout.rightSlot]);

  useEffect(() => {
    const justOpened = prevRightSlotRef.current !== 'preview' && workspaceLayout.rightSlot === 'preview';
    prevRightSlotRef.current = workspaceLayout.rightSlot;
    if (workspaceLayout.rightSlot !== 'preview' || !left) {
      followPreviewRef.current = null;
      return;
    }
    const name = primarySelected(left.selected);
    if (!name) return;
    const entry = left.entries.find((item) => item.name === name);
    const sig = `${left.path}\u0000${name}\u0000${entry?.size ?? 0}\u0000${entry?.modified ?? ''}\u0000${left.entries.length}`;
    if (sig === followPreviewRef.current) return;
    followPreviewRef.current = sig;
    if (justOpened) {
      // Slot entry: setSlot already chose the target, so record and let it stand.
      return;
    }
    const timer = window.setTimeout(() => {
      updatePreviewTarget(previewTargetFor(left, name));
    }, 180);
    return () => window.clearTimeout(timer);
  }, [left?.entries, left?.path, left?.selected, updatePreviewTarget, workspaceLayout.rightSlot]);

  useEffect(() => {
    return api().onMenuCommand((command) => {
      const c = cmds();
      switch (command) {
        case 'file:new-folder':
          c?.newFolder();
          break;
        case 'file:new-file':
          c?.newFile();
          break;
        case 'file:rename':
          c?.rename();
          break;
        case 'file:delete':
          c?.delete();
          break;
        case 'file:copy-path':
          c?.copyPath();
          break;
        case 'file:open':
          c?.open();
          break;
        case 'file:open-notepad':
          c?.openNotepad();
          break;
        case 'file:open-terminal':
          c?.openTerminal();
          break;
        case 'file:reveal':
          c?.reveal();
          break;
        case 'file:refresh':
          c?.refresh();
          break;
        case 'edit:copy':
          c?.copy();
          break;
        case 'edit:cut':
          c?.cut();
          break;
        case 'edit:paste':
          c?.paste();
          break;
        case 'edit:copy-other':
          c?.copyToOther();
          break;
        case 'edit:move-other':
          c?.moveToOther();
          break;
        case 'view:toggle-hidden':
          setShowHidden((v) => !v);
          break;
        case 'view:toggle-autonav':
          setAutoNavigate((v) => !v);
          break;
        case 'view:theme-dark':
        case 'view:theme-light':
        case 'view:theme-nord':
        case 'view:theme-dracula': {
          const id = command.replace('view:theme-', '');
          if (isThemeId(id)) setTheme(id);
          break;
        }
        case 'window:focus-left':
          setActive('left');
          break;
        case 'window:focus-right':
          setActive('right');
          break;
        case 'go:jump':
          focusJump();
          break;
        case 'go:edit-path':
          c?.editPath();
          break;
        case 'go:add-favorite':
          void addCurrentFavorite();
          break;
        case 'item:open':
          c?.openItem();
          break;
        case 'item:open-cursor':
          c?.openCursor();
          break;
        case 'item:preview': {
          const pane = activeListingPane();
          const name = pane ? primarySelected(pane.selected) : null;
          if (pane && name) setSlot('preview', previewTargetFor(pane, name));
          break;
        }
        case 'item:copy-path':
          c?.copyItemPath();
          break;
        case 'item:terminal':
          c?.terminalItem();
          break;
        case 'item:favorite': {
          const target = c?.selectedItemPath();
          if (target) void addCurrentFavorite(target);
          break;
        }
        case 'voice:navigate':
          c?.voiceNavigate();
          break;
        case 'voice:action':
          c?.voiceAction();
          break;
        case 'help:check-updates':
          checkForUpdatesNow();
          break;
        case 'help:about':
          pushLog('ZeroG FileMan — local dual-pane voice file manager (HappyMonkeyAI)');
          break;
        default:
          if (command.startsWith(OPEN_APP_COMMAND_PREFIX)) {
            const appId = command.slice(OPEN_APP_COMMAND_PREFIX.length);
            const app = allFileApps(detectedFileApps, fileAppPrefs).find((entry) => entry.id === appId);
            const target = c?.selectedItemPath();
            if (app && target) {
              void runReported(`Open with ${app.name}`, () => launchApp(app, target), pushLog);
            }
          }
          break;
      }
    });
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
    setSlot
  ]);

  const runGlobalJump = async () => {
    const q = jumpQuery.trim();
    if (!q) return;
    if (looksLikeAbsolutePath(q)) {
      await goActive(q);
      return;
    }
    cmds()?.navigateFuzzy(q);
  };

  const activePath = activeListingPane()?.path ?? '';
  const activeIsFavorite = isFavoritePath(favorites, activePath);
  const updatePromptOpen = shouldPrompt(update, updateSettings.skippedVersion, dismissedUpdate, updateAsked);

  if (!left || !right) {
    return (
      <div className="app">
        <div className="brandbar">
          <span className="brand-mark">ZEROG</span>
          <span className="brand-name">FileMan</span>
          <span className="brandbar status">Starting…</span>
        </div>
      </div>
    );
  }

  return (
    <div className="app">
      <header className="brandbar">
        <span className="brand-mark">
          <Icon name="terminal" /> ZEROG
        </span>
        <span className="brand-name">FileMan</span>
        <span className="brand-live">
          <span className="dot" /> Dual Commander
        </span>
        <div className="status">
          {clipboard?.items.length
            ? `clip: ${clipboard.mode} ${
                clipboard.items.length === 1
                  ? clipboard.items[0]!.name
                  : `${clipboard.items.length} items`
              }`
            : 'Local Electron · voice jewels ready'}
        </div>
        <div className="global-jump">
          <Icon name="spark" />
          <input
            ref={jumpInputRef}
            value={jumpQuery}
            onChange={(e) => setJumpQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void runGlobalJump();
              if (e.key === 'Escape') {
                (e.target as HTMLInputElement).blur();
              }
            }}
            placeholder="Jump path or fuzzy…"
            aria-label="Global jump"
          />
          <span className="kbd">Ctrl+K</span>
        </div>
        <select
          value={theme}
          onChange={(e) => {
            if (isThemeId(e.target.value)) setTheme(e.target.value);
          }}
          aria-label="Theme"
          style={{
            background: 'var(--panel)',
            border: '1px solid var(--border)',
            borderRadius: 4,
            padding: '2px 6px',
            fontFamily: 'var(--mono)',
            fontSize: 11
          }}
        >
          <option value="dark">Deck</option>
          <option value="light">Light</option>
          <option value="nord">Nord</option>
          <option value="dracula">Dracula</option>
        </select>
        <button
          type="button"
          className="update-button"
          title={updateSummary(update)}
          disabled={update?.mode === 'disabled' || update?.status === 'checking' || update?.status === 'downloading'}
          onClick={checkForUpdatesNow}
        >
          Updates
        </button>
      </header>

      <section className="favorites-bar" aria-label="Favorites">
        <span className="favorites-label">
          <Icon name="star" /> Fav
        </span>
        <div className="favorites-chips">
          {favorites.map((fav) => (
            <div
              key={fav.path}
              className={`fav-chip${fav.path.toLowerCase() === activePath.toLowerCase() ? ' current' : ''}`}
              title={fav.path}
            >
              <button
                type="button"
                className="fav-open"
                onClick={() => void goActive(fav.path)}
              >
                {fav.label}
              </button>
              <button
                type="button"
                className="fav-rename"
                title={`Rename ${fav.label}`}
                aria-label={`Rename ${fav.label}`}
                onClick={() => void renameFavoriteChip(fav)}
              >
                <Icon name="pencil" />
              </button>
              <button
                type="button"
                className="fav-remove"
                title={`Remove ${fav.label}`}
                aria-label={`Remove ${fav.label}`}
                onClick={() => void removeFavoriteChip(fav.path)}
              >
                ×
              </button>
            </div>
          ))}
        </div>
        <button
          type="button"
          className={`fav-add${activeIsFavorite ? ' active' : ''}`}
          title={activeIsFavorite ? 'Remove current path from favorites' : 'Add current path (Ctrl+D)'}
          disabled={!activePath}
          onClick={() => activeIsFavorite ? void removeFavoriteChip(activePath) : void addCurrentFavorite()}
        >
          <Icon name={activeIsFavorite ? 'star' : 'plus'} /> {activeIsFavorite ? 'Remove' : 'Add'}
        </button>
        <div className="bar-toggles">
          <label className="check">
            <input type="checkbox" checked={showHidden} onChange={(e) => setShowHidden(e.target.checked)} />
            Show Hidden
          </label>
          <label className="check hot">
            <input type="checkbox" checked={autoNavigate} onChange={(e) => setAutoNavigate(e.target.checked)} />
            Auto-nav
          </label>
        </div>
      </section>

      <section className="master-toolbar">
        <div className="tool-groups">
          <div className="tool-group">
            <ToolButton
              icon="chevron-left"
              title="Back (Alt+Left)"
              disabled={(() => {
                const pane = activeListingPane();
                return !pane || !canGoBack(historyOf(pane));
              })()}
              onClick={() => cmds()?.back()}
            />
            <ToolButton
              icon="chevron-right"
              title="Forward (Alt+Right)"
              disabled={(() => {
                const pane = activeListingPane();
                return !pane || !canGoForward(historyOf(pane));
              })()}
              onClick={() => cmds()?.forward()}
            />
            <ToolButton icon="level-up" title="Parent (Alt+Up)" onClick={() => cmds()?.parent()} />
            <span className="tool-sep" />
            <ToolButton icon="refresh" title="Refresh" onClick={() => cmds()?.refresh()} />
          </div>
          <div className="tool-group">
            <ToolButton icon="folder-plus" label="New Folder" hint="F7" title="New folder" tone="accent" disabled={!activeListingPane()} onClick={() => cmds()?.newFolder()} />
            <ToolButton icon="file-plus" label="New File" hint="Ctrl+N" title="New file" tone="accent" disabled={!activeListingPane()} onClick={() => cmds()?.newFile()} />
            <ToolButton icon="pencil" label="Rename" hint="F2" title="Rename" tone="warn" disabled={!activeListingPane()} onClick={() => cmds()?.rename()} />
            <ToolButton icon="trash" label="Delete" title="Delete" danger disabled={!activeListingPane()} onClick={() => cmds()?.delete()} />
          </div>
          <div className="tool-group">
            <ToolButton icon="copy" label="Copy" title="Copy to clipboard" tone="violet" disabled={!activeListingPane()} onClick={() => cmds()?.copy()} />
            <ToolButton icon="cut" label="Cut" title="Cut to clipboard" tone="ok" disabled={!activeListingPane()} onClick={() => cmds()?.cut()} />
            <ToolButton icon="clipboard" label="Paste" title="Paste" disabled={!clipboard || !activeListingPane()} onClick={() => cmds()?.paste()} />
            <ToolButton icon="send-right" label="Copy →" hint="F5" title="Copy selection to other pane" tone="violet" disabled={!activeListingPane() || !otherPaneIsListing(active, workspaceLayout.rightSlot)} onClick={() => cmds()?.copyToOther()} />
            <ToolButton icon="arrow-down" label="Move →" hint="F6" title="Move selection to other pane" tone="ok" disabled={!activeListingPane() || !otherPaneIsListing(active, workspaceLayout.rightSlot)} onClick={() => cmds()?.moveToOther()} />
            <ToolButton icon="path" label="Copy Path" title="Copy path" tone="sky" onClick={() => cmds()?.copyPath()} />
          </div>
          <div className="tool-group">
            <ToolButton icon="terminal" label="Terminal" title="Terminal here" tone="teal" onClick={() => cmds()?.openTerminal()} />
            <ToolButton
              icon="bot"
              label="Cursor"
              title="Open selection in Cursor"
              disabled={!activeListingPane()}
              onClick={() => {
                const pane = activeListingPane();
                if (!pane) return;
                const focusName = primarySelected(pane.selected);
                const target = focusName ? joinLocal(pane.path, focusName) : pane.path;
                void api().openWith(target, 'cursor');
              }}
            />
          </div>
          <div className="tool-group" role="group" aria-label="Active pane view">
            <ToolButton
              icon="list"
              title="Details view"
              disabled={!activeListingPane()}
              onClick={() => {
                const setter = active === 'left' ? setLeft : setRight;
                setter((prev) => {
                  if (!prev) return prev;
                  const next = { ...prev, viewMode: 'details' as const };
                  persistListing(active, next);
                  return next;
                });
              }}
            />
            <ToolButton
              icon="grid"
              title="Icons view (Ctrl+wheel zoom)"
              disabled={!activeListingPane()}
              onClick={() => {
                const setter = active === 'left' ? setLeft : setRight;
                setter((prev) => {
                  if (!prev) return prev;
                  const next = { ...prev, viewMode: 'icons' as const };
                  persistListing(active, next);
                  return next;
                });
              }}
            />
            <ToolButton
              icon="image"
              title="Thumbnails view (Ctrl+wheel zoom)"
              disabled={!activeListingPane()}
              onClick={() => {
                const setter = active === 'left' ? setLeft : setRight;
                setter((prev) => {
                  if (!prev) return prev;
                  const next = { ...prev, viewMode: 'thumbnails' as const };
                  persistListing(active, next);
                  return next;
                });
              }}
            />
          </div>
          <div className="tool-group" role="group" aria-label="Workspace layout">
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
            <ToolButton
              icon="split-v"
              title="Side by side"
              disabled={workspaceLayout.rightSlot === 'closed'}
              onClick={() => updateWorkspaceLayout(setLayout(workspaceLayout, 'split-v'))}
            />
            <ToolButton
              icon="split-h"
              title="Stacked"
              disabled={workspaceLayout.rightSlot === 'closed'}
              onClick={() => updateWorkspaceLayout(setLayout(workspaceLayout, 'split-h'))}
            />
            <ToolButton
              icon={workspaceLayout.maximized ? 'restore' : 'maximize'}
              title={workspaceLayout.maximized ? 'Restore split' : 'Maximize active pane'}
              disabled={workspaceLayout.rightSlot === 'closed'}
              onClick={() => updateWorkspaceLayout(toggleMaximize(workspaceLayout, active))}
            />
          </div>
        </div>
      </section>

      <main
        ref={workspaceRef}
        className={`workspace layout-${workspaceLayout.layout}${workspaceLayout.maximized ? ' maximized' : ''}`}
        style={
          {
            gridTemplateColumns: workspaceGridTemplate(workspaceLayout).columns,
            gridTemplateRows: workspaceGridTemplate(workspaceLayout).rows
          } as CSSProperties
        }
      >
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
      </main>

      <section
        className={`transcript${speechSettingsOpen ? ' settings-open' : ''}${
          transcriptDrawer.collapsed && !speechSettingsOpen ? ' collapsed' : ''
        }`}
        style={{
          height: effectiveTranscriptHeight(transcriptDrawer, speechSettingsOpen)
        }}
      >
        {!transcriptDrawer.collapsed || speechSettingsOpen ? (
          <div
            className="transcript-resize"
            role="separator"
            aria-orientation="horizontal"
            aria-label="Resize transcript drawer"
            onPointerDown={(event) => {
              event.preventDefault();
              (event.target as HTMLElement).setPointerCapture(event.pointerId);
              transcriptResizeRef.current = {
                startY: event.clientY,
                startHeight: transcriptDrawer.height
              };
            }}
            onPointerMove={(event) => {
              const drag = transcriptResizeRef.current;
              if (!drag) return;
              const nextHeight = clampTranscriptHeight(drag.startHeight + (drag.startY - event.clientY));
              updateTranscriptDrawer({ height: nextHeight, collapsed: false });
            }}
            onPointerUp={() => {
              transcriptResizeRef.current = null;
            }}
            onPointerCancel={() => {
              transcriptResizeRef.current = null;
            }}
          />
        ) : null}
        <div className="transcript-bar">
          <span className="transcript-status">
            <strong>TRANSCRIPT</strong>
            {transcriptDrawer.collapsed && !speechSettingsOpen ? (
              <>
                <span style={{ margin: '0 8px', color: 'var(--divider)' }}>·</span>
                <span className="transcript-last">{log.at(-1) ?? ''}</span>
              </>
            ) : (
              <>
                <span style={{ margin: '0 8px', color: 'var(--divider)' }}>·</span>
                fuzzy: depth-2
                <span style={{ margin: '0 8px', color: 'var(--divider)' }}>·</span>
                engine: {speechSettings.engine}
                {speechKeyStatus.stored ? (
                  <>
                    <span style={{ margin: '0 8px', color: 'var(--divider)' }}>·</span>
                    key: {speechKeyStatus.sessionOnly ? 'session' : 'stored'}
                  </>
                ) : null}
              </>
            )}
          </span>
          <span className="transcript-bar-actions">
            <button
              type="button"
              className="speech-gear"
              title={transcriptDrawer.collapsed ? 'Expand transcript' : 'Collapse transcript'}
              aria-expanded={!transcriptDrawer.collapsed}
              onClick={() => {
                if (speechSettingsOpen) setSpeechSettingsOpen(false);
                updateTranscriptDrawer({ collapsed: !transcriptDrawer.collapsed });
              }}
            >
              <Icon name={transcriptDrawer.collapsed ? 'chevron-up' : 'chevron-down'} />
              {transcriptDrawer.collapsed ? 'Expand' : 'Collapse'}
            </button>
            <button
              type="button"
              className="speech-gear"
              title="Settings"
              aria-expanded={speechSettingsOpen}
              onClick={() => {
                if (!speechSettingsOpen && transcriptDrawer.collapsed) {
                  updateTranscriptDrawer({ collapsed: false });
                }
                setSpeechSettingsOpen((v) => !v);
              }}
            >
              <Icon name="info" /> Settings
            </button>
            {!transcriptDrawer.collapsed || speechSettingsOpen ? (
              <>
                <span className="kbd">Tab</span> pane · <span className="kbd">Ctrl+K</span> jump ·{' '}
                <span className="kbd">F5/F6</span> copy/move→
              </>
            ) : null}
          </span>
        </div>
        {speechSettingsOpen ? (
          <div className="speech-settings">
            <label>
              Engine
              <select
                value={speechSettings.engine}
                onChange={(e) => updateSpeech({ engine: e.target.value as SpeechSettings['engine'] })}
              >
                <option value="demo">Demo</option>
                <option value="builtin">Builtin Whisper</option>
                <option value="server">Server ASR</option>
              </select>
            </label>
            <label>
              Model
              <select
                value={speechSettings.model}
                disabled={speechSettings.engine !== 'builtin'}
                title={describeDownload(speechSettings.model, speechSettings.precision)}
                onChange={(e) => updateSpeech({ model: e.target.value })}
              >
                {SPEECH_MODELS.map((model) => (
                  <option key={model.id} value={model.id}>
                    {model.label}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Precision
              <select
                value={speechSettings.precision}
                disabled={speechSettings.engine !== 'builtin'}
                onChange={(e) =>
                  updateSpeech({ precision: e.target.value as SpeechSettings['precision'] })
                }
              >
                {SPEECH_PRECISIONS.map((p) => (
                  <option key={p.value} value={p.value} title={p.detail}>
                    {p.label}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Device
              <select
                value={speechSettings.device}
                disabled={speechSettings.engine !== 'builtin'}
                onChange={(e) => updateSpeech({ device: e.target.value as SpeechSettings['device'] })}
              >
                <option value="wasm">WASM (CPU)</option>
                <option value="webgpu">WebGPU</option>
              </select>
            </label>
            <label>
              Language
              <select
                value={speechSettings.language}
                disabled={
                  speechSettings.engine === 'demo' ||
                  (speechSettings.engine === 'builtin' && !supportsLanguageSelection(speechSettings.model))
                }
                onChange={(e) => updateSpeech({ language: e.target.value })}
              >
                {SPEECH_LANGUAGES.map((lang) => (
                  <option key={lang.value} value={lang.value}>
                    {lang.label}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Silence RMS
              <input
                type="number"
                min={0}
                max={0.1}
                step={0.001}
                value={speechSettings.silenceRmsThreshold}
                onChange={(e) => updateSpeech({ silenceRmsThreshold: Number(e.target.value) })}
              />
            </label>
            <label>
              Max sec
              <input
                type="number"
                min={3}
                max={120}
                step={1}
                value={speechSettings.maxUtteranceSeconds}
                onChange={(e) => updateSpeech({ maxUtteranceSeconds: Number(e.target.value) })}
              />
            </label>
            <label>
              Terminal
              <select
                value={terminalPrefs.launcher}
                onChange={(e) =>
                  updateTerminalPrefs({ launcher: e.target.value as TerminalLauncher })
                }
                title="What the Terminal button opens"
              >
                <option value="system">System terminal</option>
                <option value="zerogterm">ZeroG Term</option>
                <option value="custom">Custom command</option>
              </select>
            </label>
            <label className="speech-span-2">
              Custom terminal
              <input
                value={terminalPrefs.customCommand}
                disabled={terminalPrefs.launcher !== 'custom'}
                placeholder='e.g. wt.exe -d "{path}" or "C:\Apps\Term.exe"'
                onChange={(e) => updateTerminalPrefs({ customCommand: e.target.value })}
              />
            </label>
            <label>
              Updates
              <select
                value={updateSettings.checkOnStartup ? 'startup' : 'manual'}
                disabled={update?.mode === 'disabled'}
                onChange={(e) => updateUpdateSettings({ checkOnStartup: e.target.value === 'startup' })}
              >
                <option value="startup">On startup</option>
                <option value="manual">Manual</option>
              </select>
            </label>
            <div className="speech-span-2 update-status-field">
              <span>Update status</span>
              <span className="update-summary">{updateSummary(update)}</span>
            </div>
            <div className="speech-key-row update-buttons">
              <button
                type="button"
                className="fav-add"
                disabled={update?.mode === 'disabled' || update?.status === 'checking' || update?.status === 'downloading'}
                onClick={checkForUpdatesNow}
              >
                Check now
              </button>
              <button
                type="button"
                className="fav-add"
                disabled={!updateSettings.skippedVersion}
                onClick={() => updateUpdateSettings({ skippedVersion: '' })}
              >
                {updateSettings.skippedVersion ? `Clear skipped ${updateSettings.skippedVersion}` : 'No skipped version'}
              </button>
            </div>
            <div className="speech-span-all fileapps-head">
              <span>File apps</span>
              <button type="button" className="fav-add" onClick={rescanApps}>
                Rescan
              </button>
            </div>
            <label className="speech-span-2">
              Apps folder
              <input
                value={fileAppPrefs.appsRoot}
                placeholder="Default: ~/Documents/development"
                title="Development-store folder scanned for apps that declare file associations"
                onChange={(e) => updateFileApps({ appsRoot: e.target.value })}
              />
            </label>
            <div className="speech-span-2 fileapps-detected">
              {detectedApps.length ? (
                detectedApps.map((app) => (
                  <div key={app.id} className="fileapps-row" title={app.projectDir}>
                    <span>
                      {app.name}
                      {app.version ? ` ${app.version}` : ''}
                    </span>
                    <span className="fileapps-meta">
                      {app.extensions.join(' ')} · {app.source}
                    </span>
                  </div>
                ))
              ) : (
                <div className="fileapps-meta">No apps detected — projects need build.fileAssociations in package.json.</div>
              )}
            </div>
            {extensionOptions(detectedFileApps, fileAppPrefs).map((ext) => (
              <label key={ext}>
                {ext} default
                <select
                  value={fileAppPrefs.defaults[ext] ?? ''}
                  onChange={(e) =>
                    updateFileApps({ defaults: { ...fileAppPrefs.defaults, [ext]: e.target.value } })
                  }
                >
                  <option value="">System default</option>
                  {BUILTIN_FILE_APPS.map((app) => (
                    <option key={app.id} value={app.id}>
                      {app.name}
                    </option>
                  ))}
                  {appsForExtension(ext, detectedFileApps, fileAppPrefs).map((app) => (
                    <option key={app.id} value={app.id}>
                      {app.name}
                    </option>
                  ))}
                </select>
              </label>
            ))}
            {fileAppPrefs.customApps.map((app) => (
              <div key={app.id} className="speech-span-all fileapps-row">
                <span>{app.name}</span>
                <span className="fileapps-meta" title={app.command}>
                  {app.extensions.join(' ')}
                </span>
                <button type="button" className="fav-add" onClick={() => removeCustomApp(app.id)}>
                  Remove
                </button>
              </div>
            ))}
            <div className="speech-span-all fileapps-add">
              <input
                value={appDraft.name}
                placeholder="App name"
                onChange={(e) => setAppDraft({ ...appDraft, name: e.target.value })}
              />
              <input
                value={appDraft.command}
                placeholder="C:\Path\To\App.exe"
                onChange={(e) => setAppDraft({ ...appDraft, command: e.target.value })}
              />
              <input
                value={appDraft.args}
                placeholder='Arguments, e.g. "{file}"'
                onChange={(e) => setAppDraft({ ...appDraft, args: e.target.value })}
              />
              <input
                value={appDraft.extensions}
                placeholder="Extensions: md, markdown"
                onChange={(e) => setAppDraft({ ...appDraft, extensions: e.target.value })}
              />
              <button type="button" className="fav-add" onClick={addCustomApp}>
                Add app
              </button>
            </div>
            <label className="speech-span-2">
              Server URL
              <input
                value={speechSettings.serverUrl}
                disabled={speechSettings.engine !== 'server'}
                onChange={(e) => updateSpeech({ serverUrl: e.target.value })}
                placeholder="http://127.0.0.1:8080/v1/audio/transcriptions"
              />
            </label>
            <label>
              Server model
              <input
                value={speechSettings.serverModel}
                disabled={speechSettings.engine !== 'server'}
                onChange={(e) => updateSpeech({ serverModel: e.target.value })}
              />
            </label>
            <label className="speech-span-2">
              API key {speechKeyStatus.encryptionAvailable ? '(safeStorage)' : '(session only)'}
              <div className="speech-key-row">
                <input
                  type="password"
                  value={speechKeyDraft}
                  disabled={speechSettings.engine !== 'server'}
                  placeholder={speechKeyStatus.stored ? '•••••••• (saved)' : 'Optional Bearer token'}
                  onChange={(e) => setSpeechKeyDraft(e.target.value)}
                  autoComplete="off"
                />
                <button
                  type="button"
                  className="fav-add"
                  disabled={speechSettings.engine !== 'server' || !speechKeyDraft.trim()}
                  onClick={() => {
                    void api()
                      .saveSpeechApiKey(speechKeyDraft)
                      .then((status) => {
                        setSpeechKeyStatus(status);
                        setSpeechKeyDraft('');
                        pushLog(
                          `[${stamp()}] speech API key ${status.sessionOnly ? 'held for session' : 'stored'}`
                        );
                      })
                      .catch((error) =>
                        pushLog(error instanceof Error ? error.message : String(error))
                      );
                  }}
                >
                  Save
                </button>
                <button
                  type="button"
                  className="fav-add"
                  disabled={speechSettings.engine !== 'server' || !speechKeyStatus.stored}
                  onClick={() => {
                    void api()
                      .clearSpeechApiKey()
                      .then((status) => {
                        setSpeechKeyStatus(status);
                        pushLog(`[${stamp()}] speech API key cleared`);
                      })
                      .catch((error) =>
                        pushLog(error instanceof Error ? error.message : String(error))
                      );
                  }}
                >
                  Clear
                </button>
              </div>
            </label>
            {speechSettings.engine === 'server' ? (
              <div className="endpoint-notices" role="status" aria-live="polite">
                {endpointNotices(
                  speechSettings.serverUrl,
                  speechKeyStatus.stored || speechKeyDraft.trim() !== ''
                ).map((notice) => (
                  <div key={notice.text} className={`endpoint-notice endpoint-notice-${notice.tone}`}>
                    {notice.text}
                  </div>
                ))}
              </div>
            ) : null}
          </div>
        ) : null}
        {!transcriptDrawer.collapsed || speechSettingsOpen ? (
          <>
            <div className="transcript-log">
              {log.slice(speechSettingsOpen ? -3 : -6).map((line, i) => (
                <div
                  key={`${i}-${line}`}
                  className={line.includes('→') || line.includes('navigate') ? 'line-accent' : undefined}
                >
                  {line}
                </div>
              ))}
            </div>
            <div className="transcript-input">
              <select
                value={speechSettings.engine}
                onChange={(e) => updateSpeech({ engine: e.target.value as SpeechSettings['engine'] })}
                aria-label="Speech engine"
              >
                <option value="demo">Demo</option>
                <option value="builtin">Builtin Whisper</option>
                <option value="server">Server ASR</option>
              </select>
              {speechSettings.engine === 'builtin' ? (
                <select
                  value={speechSettings.model}
                  onChange={(e) => updateSpeech({ model: e.target.value })}
                  aria-label="Whisper model"
                  title={describeDownload(speechSettings.model, speechSettings.precision)}
                >
                  {SPEECH_MODELS.map((model) => (
                    <option key={model.id} value={model.id}>
                      {model.label}
                    </option>
                  ))}
                </select>
              ) : null}
              <input
                value={demoText}
                onChange={(e) => setDemoText(e.target.value)}
                placeholder={
                  speechSettings.engine === 'demo'
                    ? 'Demo transcript…'
                    : speechSettings.engine === 'builtin'
                      ? 'Mic → local Whisper (first run downloads model)'
                      : 'Mic → server ASR'
                }
                aria-label="Demo transcript"
                disabled={speechSettings.engine !== 'demo'}
              />
              <ToolButton
                icon="mic"
                label="Nav"
                title="Navigate jewel"
                onClick={() => cmds()?.voiceNavigate()}
              />
              <ToolButton
                icon="spark"
                label="Act"
                title="Action jewel"
                onClick={() => cmds()?.voiceAction()}
              />
            </div>
          </>
        ) : null}
      </section>

      {updatePromptOpen && update && (update.status === 'available' || update.status === 'downloading' || update.status === 'ready') ? (
        <UpdatePrompt
          state={update}
          onDownload={() => void api().downloadUpdate().catch((error) => pushLog(error instanceof Error ? error.message : String(error)))}
          onInstall={() => void api().installUpdate().catch((error) => pushLog(error instanceof Error ? error.message : String(error)))}
          onOpenRelease={() => void api().openReleasePage().catch((error) => pushLog(error instanceof Error ? error.message : String(error)))}
          onLater={closeUpdatePrompt}
          onSkip={() => {
            updateUpdateSettings({ skippedVersion: update.version });
            setUpdateAsked(false);
          }}
        />
      ) : null}

      {textDialog}

      <footer className="statusbar">
        <div className="cluster" title="Pane item counts (lit = active)">
          <span>
            <span className={`dot ${active === 'left' ? 'on' : 'off'}`} /> <em>{left.entries.length}</em>
          </span>
          <span>|</span>
          <span>
            <span className={`dot ${active === 'right' ? 'on' : 'off'}`} /> <em>{right.entries.length}</em>
          </span>
        </div>
        <div className="cluster">
          jewels: click toggle · hold PTT · Esc cancel
        </div>
        <div className="cluster">
          theme: {theme} ·{' '}
          {workspaceLayout.maximized
            ? 'maximized'
            : workspaceLayout.layout === 'split-h'
              ? 'stacked'
              : 'side by side'}
        </div>
      </footer>
    </div>
  );
}

// Dropping a file onto the window would otherwise make Chromium open it in
// place of the app (main also blocks the navigation). Swallow stray drops.
for (const type of ['dragover', 'drop'] as const) {
  document.addEventListener(type, (event) => event.preventDefault());
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>
);

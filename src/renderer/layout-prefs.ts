import {
  parseWorkspaceLayoutState,
  type WorkspaceLayoutState
} from '../shared/pane-layout.js';

const STORAGE_KEY = 'zerogfileman.workspace-layout';

export function loadStoredWorkspaceLayout(): WorkspaceLayoutState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return parseWorkspaceLayoutState(null);
    return parseWorkspaceLayoutState(JSON.parse(raw));
  } catch {
    return parseWorkspaceLayoutState(null);
  }
}

export function storeWorkspaceLayout(state: WorkspaceLayoutState): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(parseWorkspaceLayoutState(state)));
  } catch {
    /* ignore */
  }
}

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

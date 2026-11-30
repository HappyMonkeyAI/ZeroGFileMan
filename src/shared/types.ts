import type { Favorite } from './favorites.js';
import type { ContextMenuTarget } from './context-menu.js';
import type { DetectedApp } from './file-apps.js';
import type { ServerTranscriptionInput } from './speech-server.js';
import type { TerminalLauncher } from './terminal-launcher.js';
import type { UpdateState } from './update.js';
import type { PreviewKind, PreviewResult, PreviewTarget } from './preview.js';

export type { Favorite };
export type { TerminalLauncher, TerminalPrefs } from './terminal-launcher.js';
export type { PreviewKind, PreviewResult, PreviewTarget };

export interface FileEntry {
  name: string;
  kind: 'file' | 'directory' | 'symlink';
  size: number;
  modified?: string;
}

export interface DirectoryListing {
  path: string;
  entries: FileEntry[];
}

/** One hit from a shallow recursive index under a pane root. */
export interface SearchHit {
  path: string;
  name: string;
  kind: FileEntry['kind'];
  /** Path relative to the search root, using the host separator. */
  relative: string;
}

export type VoiceMode = 'navigate' | 'action';

export type SpeechEngine = 'demo' | 'builtin' | 'server';

export type SpeechPrecision = 'q4' | 'q8' | 'fp16' | 'fp32';

export type SpeechTask = 'transcribe' | 'translate';

export interface SpeechSettings {
  engine: SpeechEngine;
  /** Hugging Face hub id for the builtin Whisper pipeline. */
  model: string;
  precision: SpeechPrecision;
  device: 'wasm' | 'webgpu';
  task: SpeechTask;
  serverUrl: string;
  serverModel: string;
  language: string;
  silenceRmsThreshold: number;
  maxUtteranceSeconds: number;
}

export type OpenWithApp = 'default' | 'notepad' | 'cursor' | 'explorer' | 'terminal';

export type OpenTerminalOptions = {
  launcher?: TerminalLauncher;
  customCommand?: string;
};

export type MenuCommand = string;

export type SpeechApiKeyStatus = {
  stored: boolean;
  encryptionAvailable: boolean;
  /** True when the key is held only in main-process memory this session. */
  sessionOnly: boolean;
};

export type ThumbnailResult = {
  dataUrl: string;
  width: number;
  height: number;
};

export interface FileManApi {
  listLocalDirectory(path?: string): Promise<DirectoryListing>;
  searchLocalShallow(path: string, maxDepth?: number): Promise<SearchHit[]>;
  readThumbnail(path: string, maxEdge?: number): Promise<ThumbnailResult | null>;
  /** Bounded, read-only preview payload (image / text / unsupported). */
  previewFile(path: string): Promise<PreviewResult>;
  createLocalDirectory(path: string): Promise<void>;
  createLocalFile(path: string, content?: string): Promise<void>;
  renameLocalEntry(from: string, to: string): Promise<void>;
  removeLocalEntry(path: string, kind: FileEntry['kind']): Promise<void>;
  copyLocalEntry(from: string, toDir: string): Promise<string>;
  moveLocalEntry(from: string, toDir: string): Promise<string>;
  homeDirectory(): Promise<string>;
  /** Mounted drive roots (`C:\\`, …) for the pane drive picker. */
  listLocalDrives(): Promise<string[]>;
  listFavorites(): Promise<Favorite[]>;
  addFavorite(path: string, label?: string): Promise<Favorite[]>;
  renameFavorite(path: string, label: string): Promise<Favorite[]>;
  removeFavorite(path: string): Promise<Favorite[]>;
  copyText(text: string): Promise<void>;
  openPath(path: string): Promise<void>;
  showItemInFolder(path: string): Promise<void>;
  /** Open an http(s) link from previewed Markdown in the system browser. */
  openExternalUrl(url: string): Promise<void>;
  openWith(path: string, app: OpenWithApp | string): Promise<void>;
  /** Scan the development store for apps that declare file associations. */
  detectFileApps(root?: string): Promise<DetectedApp[]>;
  /** Launch a detected/custom app with one file; main validates the command. */
  openWithApp(request: { filePath: string; command: string; args: string[]; cwd?: string }): Promise<void>;
  openTerminal(path: string, options?: OpenTerminalOptions): Promise<void>;
  speechApiKeyStatus(): Promise<SpeechApiKeyStatus>;
  saveSpeechApiKey(key: string): Promise<SpeechApiKeyStatus>;
  clearSpeechApiKey(): Promise<SpeechApiKeyStatus>;
  /** Server speech: main posts the audio with the stored key; returns the transcript. */
  transcribeViaServer(request: ServerTranscriptionInput): Promise<string>;
  updateState(): Promise<UpdateState>;
  checkForUpdates(): Promise<UpdateState>;
  downloadUpdate(): Promise<UpdateState>;
  installUpdate(): Promise<void>;
  openReleasePage(): Promise<void>;
  onUpdateState(callback: (state: UpdateState) => void): () => void;
  /** Pop up the native right-click menu; picks arrive via onMenuCommand. */
  showContextMenu(target: ContextMenuTarget): Promise<void>;
  onMenuCommand(callback: (command: MenuCommand) => void): () => void;
}

declare global {
  interface Window {
    fileman: FileManApi;
  }
}

export {};

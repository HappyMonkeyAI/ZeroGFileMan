import {
  app,
  BrowserWindow,
  clipboard,
  ipcMain,
  Menu,
  net,
  safeStorage,
  session,
  shell,
  type IpcMainInvokeEvent
} from 'electron';
import { existsSync } from 'node:fs';
import { access, constants } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { detectLocalApps } from './app-detect.js';
import { buildContextMenu, parseContextMenuTarget } from '../shared/context-menu.js';
import { appCommandProblem, resolveAppArgs } from '../shared/file-apps.js';
import { parseServerTranscriptionInput, transcribeViaServer } from '../shared/speech-server.js';
import { isAppUrl, type AppLocation } from './app-origin.js';
import { installApplicationMenu } from './app-menu.js';
import { addFavorite, listFavorites, removeFavorite, renameFavorite } from './favorites-store.js';
import { LATEST_RELEASE_API, RELEASES_URL, safeReleaseUrl, updateMode } from '../shared/update.js';
import { UpdateService, type InstallUpdater } from './update-service.js';
import {
  copyLocalEntry,
  createLocalDirectory,
  createLocalFile,
  listLocalDirectory,
  listLocalDrives,
  localHome,
  moveLocalEntry,
  removeLocalEntry,
  renameLocalEntry,
  resolveLocalPath,
  searchLocalShallow
} from './local-fs.js';
import { readPreview } from './preview-fs.js';
import { defaultSecretsPath, SecretStore, SPEECH_API_KEY } from './secret-store.js';
import { spawnDetached } from './safe-spawn.js';
import { safeExternalUrl } from '../shared/open-url.js';
import { openSystemTerminal, openTerminalForPath } from './terminal-launch.js';
import { readThumbnail } from './thumbnails.js';
import type { FileEntry, SpeechApiKeyStatus } from '../shared/types.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
let mainWindow: BrowserWindow | undefined;

const secrets = new SecretStore({
  filePath: defaultSecretsPath(app.getPath('userData')),
  crypto: safeStorage
});
/** Fallback when safeStorage encryption is unavailable — never written to disk. */
let sessionSpeechKey: string | null = null;

async function speechKeyStatus(): Promise<SpeechApiKeyStatus> {
  const stored = (await secrets.has(SPEECH_API_KEY)) || Boolean(sessionSpeechKey);
  return {
    stored,
    encryptionAvailable: secrets.encryptionAvailable(),
    sessionOnly: Boolean(sessionSpeechKey) && !(await secrets.has(SPEECH_API_KEY))
  };
}

const distIndex = join(root, 'dist', 'renderer', 'index.html');
const appLocation: AppLocation =
  existsSync(distIndex) && !process.env.VITE_DEV_SERVER_URL
    ? { kind: 'file', url: pathToFileURL(distIndex).href }
    : { kind: 'dev', url: process.env.VITE_DEV_SERVER_URL ?? 'http://127.0.0.1:5174/' };

function createWindow(): void {
  const iconPath = join(root, 'build', process.platform === 'win32' ? 'icon.ico' : 'icon.png');
  mainWindow = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 960,
    minHeight: 600,
    backgroundColor: '#070b12',
    autoHideMenuBar: true,
    ...(existsSync(iconPath) ? { icon: iconPath } : {}),
    webPreferences: {
      preload: join(root, 'dist', 'main', 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });

  // The preload stays attached across navigations, so the window may only ever
  // show the app itself: no dropped files, links, redirects or popups.
  const blockForeign = (event: Electron.Event, url: string) => {
    if (!isAppUrl(url, appLocation)) {
      event.preventDefault();
      console.warn(`Blocked navigation to ${url}`);
    }
  };
  mainWindow.webContents.on('will-navigate', blockForeign);
  mainWindow.webContents.on('will-redirect', blockForeign);
  mainWindow.webContents.on('will-attach-webview', (event) => event.preventDefault());
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

  if (appLocation.kind === 'file') {
    void mainWindow.loadFile(distIndex);
  } else {
    void mainWindow.loadURL(appLocation.url);
  }
}

installApplicationMenu(() => mainWindow);

/** ipcMain.handle, but only for calls from the app's own page. */
function handle(
  channel: string,
  listener: (event: IpcMainInvokeEvent, ...args: any[]) => unknown
): void {
  ipcMain.handle(channel, (event, ...args) => {
    if (!isAppUrl(event.senderFrame?.url, appLocation)) {
      throw new Error(`Refused ${channel} from an untrusted page.`);
    }
    return listener(event, ...args);
  });
}

function asKind(value: unknown): FileEntry['kind'] {
  if (value === 'directory' || value === 'symlink' || value === 'file') return value;
  throw new Error('Invalid entry kind.');
}

const updates = new UpdateService({
  mode: updateMode({ isPackaged: app.isPackaged, platform: process.platform, env: process.env }),
  currentVersion: app.getVersion(),
  loadUpdater: async () => {
    const module = await import('electron-updater');
    return (module.default ?? module).autoUpdater as unknown as InstallUpdater;
  },
  fetchLatest: async () => {
    const response = await net.fetch(LATEST_RELEASE_API, {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'ZeroGFileMan-update-check' },
      signal: AbortSignal.timeout(15_000)
    });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`GitHub answered ${response.status} to the update check.`);
    return response.json();
  },
  onChange: (state) => mainWindow?.webContents.send('updates:state', state)
});

handle('updates:state', () => updates.current());
handle('updates:check', () => updates.check());
handle('updates:download', () => updates.download());
handle('updates:install', () => updates.install());
handle('updates:openRelease', () => {
  const state = updates.current();
  const url = 'releaseUrl' in state ? safeReleaseUrl(state.releaseUrl) : RELEASES_URL;
  return shell.openExternal(url);
});

handle('fs:home', () => localHome());
handle('fs:drives', () => listLocalDrives());
handle('favorites:list', () => listFavorites());
handle('favorites:add', (_e, path: unknown, label?: unknown) => addFavorite(path, label));
handle('favorites:rename', (_e, path: unknown, label: unknown) => renameFavorite(path, label));
handle('favorites:remove', (_e, path: unknown) => removeFavorite(path));
handle('fs:list', (_e, path?: unknown) =>
  listLocalDirectory(typeof path === 'string' ? path : undefined)
);
handle('fs:search', (_e, path: unknown, maxDepth?: unknown) =>
  searchLocalShallow(String(path), typeof maxDepth === 'number' ? maxDepth : 2)
);
handle('fs:thumbnail', (_e, path: unknown, maxEdge?: unknown) =>
  readThumbnail(path, typeof maxEdge === 'number' ? maxEdge : 256)
);
handle('fs:preview', (_e, path: unknown) => readPreview(path));
handle('fs:mkdir', (_e, path: unknown) => createLocalDirectory(String(path)));
handle('fs:create-file', (_e, path: unknown, content?: unknown) =>
  createLocalFile(String(path), typeof content === 'string' ? content : '')
);
handle('fs:rename', (_e, from: unknown, to: unknown) =>
  renameLocalEntry(String(from), String(to))
);
handle('fs:remove', (_e, path: unknown, kind: unknown) =>
  removeLocalEntry(String(path), asKind(kind))
);
handle('fs:copy', (_e, from: unknown, toDir: unknown) =>
  copyLocalEntry(String(from), String(toDir))
);
handle('fs:move', (_e, from: unknown, toDir: unknown) =>
  moveLocalEntry(String(from), String(toDir))
);
handle('clipboard:write', (_e, text: unknown) => {
  if (typeof text !== 'string') throw new Error('Clipboard text required.');
  clipboard.writeText(text);
});
handle('shell:openPath', async (_e, path: unknown) => {
  const target = resolveLocalPath(path);
  const err = await shell.openPath(target);
  if (err) throw new Error(err);
});
handle('shell:showItem', (_e, path: unknown) => {
  shell.showItemInFolder(resolveLocalPath(path));
});
handle('shell:openUrl', async (_e, url: unknown) => {
  const safe = safeExternalUrl(url);
  if (!safe) throw new Error('Only web links can be opened.');
  await shell.openExternal(safe);
});
handle('shell:openWith', async (_e, path: unknown, appName: unknown) => {
  const target = resolveLocalPath(path);
  const which = typeof appName === 'string' ? appName.trim().toLowerCase() : 'default';

  if (which === 'explorer' || which === 'reveal') {
    shell.showItemInFolder(target);
    return;
  }
  if (which === 'notepad' && process.platform === 'win32') {
    spawnDetached('notepad.exe', [target]);
    return;
  }
  if (which === 'cursor') {
    spawnDetached(process.platform === 'win32' ? 'cursor.cmd' : 'cursor', [target]);
    return;
  }
  if (which === 'terminal') {
    openSystemTerminal(target);
    return;
  }

  const err = await shell.openPath(target);
  if (err) throw new Error(err);
});

handle('shell:openTerminal', (_e, path: unknown, options?: unknown) => {
  const opts =
    options && typeof options === 'object'
      ? (options as { launcher?: unknown; customCommand?: unknown })
      : {};
  openTerminalForPath({
    path,
    launcher: opts.launcher,
    customCommand: opts.customCommand
  });
});

handle('apps:detect', (_e, root: unknown) => detectLocalApps(root));

handle('apps:open', async (_e, raw: unknown) => {
  const request = (raw ?? {}) as { filePath?: unknown; command?: unknown; args?: unknown; cwd?: unknown };
  const filePath = resolveLocalPath(request.filePath);
  if (!existsSync(filePath)) throw new Error('That file no longer exists.');
  const command = typeof request.command === 'string' ? request.command.trim() : '';
  if (!command || !isAbsolute(command) || !existsSync(command)) throw new Error('App executable not found.');
  const commandProblem = appCommandProblem(command, process.platform);
  if (commandProblem) throw new Error(commandProblem);
  if (process.platform !== 'win32') {
    try {
      await access(command, constants.X_OK);
    } catch {
      throw new Error('The app must be an executable file.');
    }
  }
  const args = Array.isArray(request.args) ? request.args : [];
  if (
    args.length > 32 ||
    args.some((arg) => typeof arg !== 'string' || arg.length > 2048 || /[\0\r\n]/.test(arg))
  ) {
    throw new Error('Invalid app arguments.');
  }
  const cwd =
    typeof request.cwd === 'string' && request.cwd && isAbsolute(request.cwd) && existsSync(request.cwd)
      ? request.cwd
      : undefined;
  const resolved = resolveAppArgs(args as string[], filePath);
  await new Promise<void>((resolvePromise, reject) => {
    spawnDetached(command, resolved, { cwd, onError: reject });
    setTimeout(resolvePromise, 150);
  });
});

handle('contextMenu:show', (event, raw: unknown) => {
  const target = parseContextMenuTarget(raw);
  const window = BrowserWindow.fromWebContents(event.sender) ?? undefined;
  const menu = Menu.buildFromTemplate(
    buildContextMenu(target, process.platform).map((entry) =>
      entry.type === 'separator'
        ? { type: 'separator' as const }
        : {
            label: entry.label,
            enabled: entry.enabled ?? true,
            accelerator: entry.accelerator,
            // Shortcut hints only; the renderer and app menu own the real bindings.
            registerAccelerator: false,
            click: () => event.sender.send('menu:command', entry.command)
          }
    )
  );
  menu.popup({ window });
});

handle('speechKey:status', () => speechKeyStatus());
handle('speechKey:save', async (_event, key: unknown) => {
  const value = typeof key === 'string' ? key.trim() : '';
  if (!value) {
    sessionSpeechKey = null;
    await secrets.clear(SPEECH_API_KEY);
    return speechKeyStatus();
  }
  if (secrets.encryptionAvailable()) {
    sessionSpeechKey = null;
    await secrets.set(SPEECH_API_KEY, value);
  } else {
    // Refuse silent plaintext on disk; keep in-memory for this session only.
    sessionSpeechKey = value;
  }
  return speechKeyStatus();
});
handle('speechKey:clear', async () => {
  sessionSpeechKey = null;
  await secrets.clear(SPEECH_API_KEY);
  return speechKeyStatus();
});
// The key is used here and never returned to the renderer.
handle('speech:transcribeServer', async (_event, raw: unknown) => {
  const input = parseServerTranscriptionInput(raw);
  const apiKey = (await secrets.get(SPEECH_API_KEY)) ?? sessionSpeechKey ?? undefined;
  return transcribeViaServer({ ...input, apiKey });
});

app.whenReady().then(() => {
  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback, details) => {
    // Judge the frame that asked, not just the top-level page.
    const requester = details.requestingUrl || webContents.getURL();
    callback(permission === 'media' && isAppUrl(requester, appLocation));
  });
  createWindow();
});
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
});

import path from 'node:path';
import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  app,
  BrowserWindow,
  dialog,
  Menu,
  ipcMain,
  protocol,
  session,
  webContents,
  type OpenDialogOptions,
} from 'electron';
import { configureNimiElectronAppHostProfile } from '@nimiplatform/kit/shell/electron/host-profile';
import type { NimiElectronAgentCenterOpenFileDialog } from '@nimiplatform/kit/shell/electron/main';

configureNimiElectronAppHostProfile(app);
const {
  createNimiElectronAppChromeHost,
  createNimiElectronAppChromeWindowOptions,
  isAllowedElectronRendererUrl,
  registerNimiElectronAppAssetProtocolScheme,
  registerNimiElectronAppBridge,
} = await import('@nimiplatform/kit/shell/electron/main');
import {
  parseZhiyuResourcePackPlacementAck,
  ZHIYU_RESOURCE_PACK_PLACEMENT_ACK_CHANNEL,
  ZHIYU_RESOURCE_PACK_PLACEMENT_EVENT_CHANNEL,
} from './resource-pack-placement-ipc.js';
import { createZhiyuConversationDelivery } from './zhiyu-conversation-delivery.js';
import { randomUUID } from 'node:crypto';
import { resolveZhiyuResourcePackPlacementAgentHandle } from './resource-pack-placement-agent-resolution.js';
import { registerZhiyuWorkHandoffIpc } from './work-handoff-ipc.js';
import { zhiyuWindowCommands, zhiyuWindowNames } from './window-chrome.js';

const APP_ID = 'nimi.zhiyu';
app.setName(zhiyuWindowNames.en);

const currentFilePath = fileURLToPath(import.meta.url);
const currentDir = path.dirname(currentFilePath);
const appRoot = path.resolve(currentDir, '..');
const preloadPath = path.join(currentDir, 'preload.cjs');
const windowIconPath = path.join(currentDir, process.platform === 'win32' ? 'app-icon.ico' : process.platform === 'darwin' ? 'app-icon-macos.png' : 'app-icon.png');
const rendererDistIndex = path.join(appRoot, 'dist', 'index.html');
const rendererDistUrl = pathToFileURL(rendererDistIndex).toString();
const rendererUrl = app.isPackaged ? '' : readArgument('--nimi-dev-renderer-url')
  || normalizeText(process.env.NIMI_ZHIYU_ELECTRON_RENDERER_URL);
const entryUrl = new URL(rendererUrl || rendererDistUrl).href;
const appPackage = JSON.parse(readFileSync(path.join(appRoot, 'package.json'), 'utf8')) as { version: string };
const chromeHost = createNimiElectronAppChromeHost({
  metadata: { get name() { return app.getName(); }, version: appPackage.version },
  allowedRendererUrls: allowedRendererUrls(), app, menu: Menu, appCommands: zhiyuWindowCommands,
});
let registeredAppBridge: ReturnType<typeof registerNimiElectronAppBridge> | undefined;
let resettingRenderer = false;
let quitting = false;
let scopeReset: Promise<void> | undefined;
let mainWindow: BrowserWindow | undefined;
let subscription: { stop(): Promise<void> } | undefined;
let pendingPlacement: { id: string; finish(opened: boolean): void } | undefined;
const conversation = createZhiyuConversationDelivery(() => {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('nimi:zhiyu:conversation-open:event');
});

if (process.platform === 'win32') {
  // Separate each App and its development carrier in the Windows taskbar.
  app.setAppUserModelId(`ai.nimi.apps.${APP_ID}${app.isPackaged ? '' : '.dev'}`);
}
configureZhiyuElectronChromiumRuntime();
registerNimiElectronAppAssetProtocolScheme(protocol);

function ownsSender(event: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent): boolean {
  return Boolean(!quitting && mainWindow && !mainWindow.isDestroyed() && event.sender === mainWindow.webContents
    && !event.sender.isDestroyed() && event.senderFrame && event.senderFrame === event.sender.mainFrame
    && isAllowedElectronRendererUrl(event.senderFrame.url, allowedRendererUrls()));
}

ipcMain.handle('nimi:zhiyu:conversation-open:read', event => ownsSender(event) ? conversation.read() : null);
ipcMain.on('nimi:zhiyu:conversation-open:ack', (event, payload) => {
  if (ownsSender(event)) conversation.acknowledge(payload);
});
ipcMain.on(ZHIYU_RESOURCE_PACK_PLACEMENT_ACK_CHANNEL, (event, payload) => {
  if (!ownsSender(event) || !pendingPlacement) return;
  try {
    const ack = parseZhiyuResourcePackPlacementAck(payload);
    if (ack.requestId === pendingPlacement.id) pendingPlacement.finish(ack.status === 'ready');
  } catch { pendingPlacement.finish(false); }
});

const workHandoffIpc = registerZhiyuWorkHandoffIpc({
  ipcMain,
  authorizeSender: ownsSender,
  getAgentSessionClient: () => registeredAppBridge?.services.agentSession,
});

const openZhiyuAgentCenterFileDialog: NimiElectronAgentCenterOpenFileDialog = async (payload) => {
  const properties: OpenDialogOptions['properties'] = [
    payload.kind === 'directory' ? 'openDirectory' : 'openFile',
  ];
  if (payload.multiple) properties.push('multiSelections');
  const options: OpenDialogOptions = {
    title: payload.title,
    properties,
    filters: payload.filters?.map((filter) => ({
      name: filter.name,
      extensions: [...filter.extensions],
    })),
  };
  const result = mainWindow
    ? await dialog.showOpenDialog(mainWindow, options)
    : await dialog.showOpenDialog(options);
  return { canceled: result.canceled, paths: result.filePaths };
};

void app.whenReady().then(async () => {
  if (process.platform === 'darwin' && !app.isPackaged) app.dock?.setIcon(windowIconPath);
  registeredAppBridge = registerNimiElectronAppBridge({
    chromeHost,
    appId: APP_ID,
    allowedRendererUrls: allowedRendererUrls(),
    assetMediaPlatform: { protocol, webRequest: session.defaultSession.webRequest, webContents },
    allowResourcePackImport: true,
    agentCenterOpenFileDialog: openZhiyuAgentCenterFileDialog,
    ipcMain,
    onSessionInvalidated: resetAccountScopedRenderer,
    onSessionReady(services) {
      stopReceiving();
      subscription = services.activity.onOpenRequest(async ({ partnerConversation: target }) => {
        if (!target || !registeredAppBridge || !mainWindow) return 'object-unavailable';
        const window = mainWindow;
        await focusZhiyuMainWindow();
        if (target.showResourcePack) {
          const resolved = await resolveZhiyuResourcePackPlacementAgentHandle(
            registeredAppBridge.localAppHost, target.conversationAnchorId,
          );
          if (resolved.status !== 'ready' || window !== mainWindow || window.isDestroyed()) return 'object-unavailable';
          const opened = await showResourcePack(window, resolved.agentHandle);
          return opened ? 'opened' : 'object-unavailable';
        }
        const { conversationAnchorId, messageId, text } = target;
        try {
          await conversation.deliver({ conversationAnchorId, ...(messageId && { messageId }), ...(text && { text }) });
          return 'opened';
        } catch {
          return 'object-unavailable';
        }
      });
    },
  });

  await createMainWindow();

  const activate = () => {
    if (quitting || resettingRenderer) return;
    if (BrowserWindow.getAllWindows().length === 0) void createMainWindow();
    else if (mainWindow?.isMinimized()) mainWindow.restore();
  };
  app.on('activate', activate);
  app.on('did-become-active', activate);
});

function showResourcePack(window: BrowserWindow, agentHandle: string): Promise<boolean> {
  pendingPlacement?.finish(false);
  return new Promise(resolve => {
    const id = randomUUID();
    const timer = setTimeout(() => finish(false), 12_000);
    function finish(opened: boolean) {
      if (pendingPlacement?.id !== id) return;
      clearTimeout(timer);
      pendingPlacement = undefined;
      resolve(opened);
    }
    pendingPlacement = { id, finish };
    window.webContents.send(ZHIYU_RESOURCE_PACK_PLACEMENT_EVENT_CHANNEL, { schemaVersion: 1, requestId: id, agentHandle });
  });
}

function stopReceiving() {
  conversation.close();
  pendingPlacement?.finish(false);
  void subscription?.stop().catch(() => undefined);
  subscription = undefined;
}

function resetAccountScopedRenderer(cause: { reasonCode: string; retryable: boolean }): void {
  stopReceiving();
  workHandoffIpc.invalidate(cause);
  if (quitting || scopeReset || !BrowserWindow.getAllWindows().length) return;
  resettingRenderer = true;
  for (const window of BrowserWindow.getAllWindows()) window.destroy();
  scopeReset = (async () => {
    if (quitting) return;
    await createMainWindow();
    })().catch(error => { process.stderr.write(`[zhiyu-session-reset] ${String(error)}\n`); }).finally(() => { scopeReset = undefined; resettingRenderer = false; });
}

function configureZhiyuElectronChromiumRuntime(): void {
  app.commandLine.appendSwitch('disable-background-networking');
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin' && !resettingRenderer) {
    app.quit();
  }
});

app.on('before-quit', () => {
  quitting = true;
  stopReceiving();
});
app.on('will-quit', () => chromeHost.dispose());

async function createMainWindow(): Promise<BrowserWindow> {
  const window = new BrowserWindow({
    ...createNimiElectronAppChromeWindowOptions(),
    width: 1280,
    height: 860,
    minWidth: 360,
    minHeight: 720,
    icon: windowIconPath,
    title: app.getName(),
    autoHideMenuBar: true,
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  mainWindow = window;
  // The renderer resolves Home's language. The native menu accepts only
  // this window's two product names, never a page-supplied custom label.
  window.on('page-title-updated', (_event, title) => {
    if (window !== mainWindow || window.webContents.getURL() !== entryUrl) return;
    if (title === zhiyuWindowNames.en || title === zhiyuWindowNames.zh) app.setName(title);
  });
  chromeHost.bindWindow(window);
  window.on('closed', () => {
    if (mainWindow === window) {
      if (!resettingRenderer) workHandoffIpc.invalidate();
      mainWindow = undefined;
      conversation.close();
      pendingPlacement?.finish(false);
    }
  });
  secureZhiyuWindow(window);
  await window.loadURL(entryUrl);
  return window;
}

async function focusZhiyuMainWindow(): Promise<void> {
  const window = mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined;
  if (!window) throw new Error('zhiyu-resource-pack-placement-window-unavailable');
  if (window.isMinimized()) window.restore();
  window.show();
  window.moveTop();
  window.focus();
}

function secureZhiyuWindow(window: BrowserWindow): void {
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event, url) => {
    if (!isZhiyuRendererUrl(url)) {
      event.preventDefault();
    }
  });
}

function allowedRendererUrls(): string[] {
  const urls = new Set<string>([entryUrl]);
  for (const url of normalizeText(process.env.NIMI_ZHIYU_ELECTRON_ALLOWED_RENDERER_URLS).split(',')) {
    const normalized = normalizeText(url);
    if (normalized) {
      urls.add(normalized);
    }
  }
  return [...urls];
}

function isZhiyuRendererUrl(url: string): boolean {
  return isAllowedElectronRendererUrl(url, allowedRendererUrls());
}

function normalizeText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function readArgument(name: string): string {
  return readOptionalArgument(name) || '';
}

function readOptionalArgument(name: string): string | undefined {
  const prefix = `${name}=`;
  const argument = process.argv.find((candidate) => candidate.startsWith(prefix));
  return argument === undefined ? undefined : normalizeText(argument.slice(prefix.length));
}

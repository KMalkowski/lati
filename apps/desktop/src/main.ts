import { execFile } from "node:child_process";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { BrowserWindow, Menu, app, clipboard, dialog, ipcMain, nativeTheme, protocol, safeStorage, session, shell } from "electron";
import { IPC_EVENT, IPC_INVOKE, type RpcMethod, type ServerEvent } from "@lati/contracts";
import { Antigravity, ClaudeProvider } from "@lati/providers";
import { Effect, Layer, ManagedRuntime } from "effect";
import { readMaterial } from "./material.ts";
import { Lati, type LatiApp, RpcError } from "./server/app.ts";
import { Devices } from "./server/devices.ts";
import { loadShellEnv } from "./server/shell-env.ts";
import { VISUAL_FRAME_SCHEME, readVisualFrame, visualFrameHeaders } from "./server/visual-frame.ts";
import { visualChecker } from "./visual-check.ts";

const DEV_URL = app.isPackaged ? undefined : process.env.LATI_DEV_URL;
const isDev = Boolean(DEV_URL);
const INDEX_FILE = path.join(import.meta.dirname, "..", "..", "web", "dist", "index.html");
/** The one document the app may show and accept IPC from. */
const APP_URL = DEV_URL ? new URL(DEV_URL).href : pathToFileURL(INDEX_FILE).href;
const isAppUrl = (url: string): boolean => {
  try {
    const u = new URL(url);
    u.hash = "";
    return u.href === APP_URL || (isDev && u.origin === new URL(APP_URL).origin);
  } catch {
    return false;
  }
};

app.setName("Lati");
// A second process would treat the first one's running jobs as crashed, and app.quit() alone is asynchronous.
const isPrimary = app.requestSingleInstanceLock();
if (!isPrimary) app.exit(0);
app.on("second-instance", () => showWindow());
let mainWindow: BrowserWindow | null = null;

function showWindow(): BrowserWindow | null {
  if (!app.isReady() || !lati) return null;
  if (!mainWindow || mainWindow.isDestroyed()) mainWindow = createWindow();
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.focus();
  return mainWindow;
}
let lati: LatiApp | null = null;

function emit(event: ServerEvent): void {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(IPC_EVENT, event);
}

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: app.isPackaged ? 1320 : Number(process.env.LATI_WINDOW_WIDTH ?? 1320),
    height: 860,
    minWidth: 900,
    minHeight: 600,
    title: "Lati",
    titleBarStyle: "hiddenInset",
    trafficLightPosition: { x: 16, y: 18 },
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#131412" : "#fbfcf9",
    show: false,
    webPreferences: {
      preload: path.join(import.meta.dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // The preload also runs in a visual's frame, where it removes WebRTC and exposes nothing.
      nodeIntegrationInSubFrames: true,
      spellcheck: true,
    },
  });
  win.once("ready-to-show", () => win.show());
  win.on("closed", () => {
    if (mainWindow === win) mainWindow = null;
  });

  // A page with Lati's bridge never navigates away: links open in the browser.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (event, url) => {
    if (!isAppUrl(url)) {
      event.preventDefault();
      if (/^https?:\/\//.test(url)) void shell.openExternal(url);
    }
  });

  const route = process.env.LATI_ROUTE ?? "/";
  if (DEV_URL) void win.loadURL(`${DEV_URL}#${route}`);
  else void win.loadFile(INDEX_FILE, { hash: route });

  const shot = app.isPackaged ? undefined : process.env.LATI_SCREENSHOT;
  if (shot) {
    win.webContents.once("did-finish-load", () => {
      setTimeout(async () => {
        const js = process.env.LATI_SCREENSHOT_JS;
        if (js) {
          await win.webContents.executeJavaScript(js).catch((error: unknown) => console.error("LATI_SCREENSHOT_JS failed:", error));
          await new Promise((r) => setTimeout(r, 400));
        }
        const image = await win.webContents.capturePage();
        const { writeFile } = await import("node:fs/promises");
        await writeFile(shot, image.toPNG());
        app.quit();
      }, Number(process.env.LATI_SCREENSHOT_DELAY ?? 3000));
    });
  }
  return win;
}

function buildMenu(): void {
  const template: Electron.MenuItemConstructorOptions[] = [
    {
      label: "Lati",
      submenu: [
        { role: "about" },
        { type: "separator" },
        { label: "Settings…", accelerator: "Cmd+,", click: () => emitNavigate("/settings") },
        { type: "separator" },
        { role: "hide" },
        { role: "hideOthers" },
        { role: "unhide" },
        { type: "separator" },
        { role: "quit" },
      ],
    },
    {
      label: "File",
      submenu: [
        { label: "New Goal", accelerator: "Cmd+N", click: () => emitNavigate("/new") },
        { type: "separator" },
        { role: "close" },
      ],
    },
    { role: "editMenu" },
    {
      label: "View",
      submenu: [
        { label: "Knowledge Graph", accelerator: "Cmd+G", click: () => emitNavigate("/graph") },
        { type: "separator" },
        { role: "reload" },
        ...(app.isPackaged ? [] : [{ role: "toggleDevTools" } as const]),
        { type: "separator" },
        { role: "resetZoom" },
        { role: "zoomIn" },
        { role: "zoomOut" },
        { type: "separator" },
        { role: "togglefullscreen" },
      ],
    },
    { role: "windowMenu" },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function emitNavigate(to: string): void {
  const reopened = !mainWindow || mainWindow.isDestroyed();
  const win = showWindow();
  if (!win) return;
  if (reopened) win.webContents.once("did-finish-load", () => win.webContents.send("lati:navigate", to));
  else win.webContents.send("lati:navigate", to);
}

function hardenSessions(): void {
  // Header hooks don't apply to file:// pages: the CSP is a meta tag (apps/web/vite.config.ts).
  session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  session.defaultSession.setPermissionCheckHandler(() => false);
  // Every address in the scheme is the same empty page, so a visual that navigates its frame gets nowhere.
  protocol.handle(VISUAL_FRAME_SCHEME, async () => new Response(new Uint8Array(await readVisualFrame(path.dirname(INDEX_FILE))), { headers: visualFrameHeaders(false) }));
}

if (isPrimary) app.whenReady().then(async () => {
  const theme = app.isPackaged ? undefined : process.env.LATI_THEME;
  nativeTheme.themeSource = theme === "dark" || theme === "light" ? theme : "system";
  hardenSessions();
  buildMenu();

  const env = Effect.runPromise(loadShellEnv(process.env));
  const dataDir = process.env.LATI_DATA_DIR ?? path.join(app.getPath("userData"), "data");
  let devices: Devices | null = null;
  const runtime = ManagedRuntime.make(
    Lati.layer({
      dataDir,
      env,
      host: {
        devices: (input) => {
          if (!devices) throw new Error("Device access is starting.");
          return devices.control(input);
        },
        homeDir: app.getPath("home"),
        checkVisual: visualChecker(path.dirname(INDEX_FILE), path.join(import.meta.dirname, "preload.cjs")),
        copyText: (text) => clipboard.writeText(text),
        // Only Google's sign-in page (the Antigravity sign-in) may be opened.
        openExternal: async (url) => {
          if (!url.startsWith("https://accounts.google.com/")) throw new Error("Lati only opens Google's sign-in page here.");
          await shell.openExternal(url);
        },
        secrets: {
          locked: async () =>
            process.platform === "darwin" &&
            (await promisify(execFile)(path.join(import.meta.dirname, "keychain-status"), [], { timeout: 2000 })).stdout.trim() === "locked",
          encrypt: async (plain) => {
            if (!(await safeStorage.isAsyncEncryptionAvailable())) throw new Error("The Keychain isn't available to store the token.");
            return (await safeStorage.encryptStringAsync(plain)).toString("base64");
          },
          decrypt: async (cipher) => (await safeStorage.decryptStringAsync(Buffer.from(cipher, "base64"))).result,
        },
        pickMaterial: async () => {
          const selected = await dialog.showOpenDialog(mainWindow!, {
            title: "Choose study material",
            properties: ["openFile"],
            filters: [{ name: "Study material", extensions: ["pdf", "txt", "md", "png", "jpg", "jpeg", "heic"] }],
          });
          return selected.canceled || !selected.filePaths[0] ? null : readMaterial(selected.filePaths[0]);
        },
        pickFolder: async (title, defaultPath) => {
          const res = await dialog.showOpenDialog(mainWindow!, {
            title,
            defaultPath,
            properties: ["openDirectory", "showHiddenFiles"],
          });
          return res.canceled ? null : (res.filePaths[0] ?? null);
        },
        pickSaveFile: async (title, defaultName) => {
          const res = await dialog.showSaveDialog(mainWindow!, { title, defaultPath: path.join(app.getPath("documents"), defaultName) });
          return res.canceled ? null : (res.filePath ?? null);
        },
      },
      emit,
      antigravity: new Antigravity(dataDir),
    }).pipe(Layer.provide(ClaudeProvider.layer)),
  );
  try {
    lati = await runtime.runPromise(Lati.use((server) => Effect.succeed(server)));
  } catch (error) {
    dialog.showErrorBox("Lati can't open", error instanceof Error ? error.message : String(error));
    app.exit(1);
    return;
  }
  devices = new Devices(lati, path.dirname(INDEX_FILE));
  devices.restore();

  ipcMain.handle(IPC_INVOKE, async (event, method: RpcMethod, input: unknown) => {
    // Only the app document, in the main window's top frame, may call in.
    const frame = event.senderFrame;
    if (!frame || !mainWindow || frame !== mainWindow.webContents.mainFrame || !isAppUrl(frame.url)) {
      return { ok: false, error: "Forbidden" };
    }
    try {
      return { ok: true, value: await lati!.handle(method, input) };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!(error instanceof RpcError)) console.error(`[lati] ${method} failed:`, error);
      return { ok: false, error: message };
    }
  });

  mainWindow = createWindow();

  // Exits rather than calling quit() again: a quit restarted after will-quit was prevented never finishes.
  let disposing: Promise<void> | null = null;
  app.on("will-quit", (event) => {
    event.preventDefault();
    disposing ??= (devices ? devices.close() : Promise.resolve()).finally(() => runtime.dispose()).finally(() => app.exit(0));
  });

  app.on("activate", () => {
    // Not a count of windows: a visual being checked has a hidden one of its own.
    if (!mainWindow || mainWindow.isDestroyed()) showWindow();
  });

  let quitting = false;
  app.on("before-quit", (event) => {
    if (quitting || !lati?.engine.anyRunning()) return;
    event.preventDefault();
    quitting = true;
    void lati.engine.shutdown().finally(() => {
      app.quit();
      // Still running a few seconds later: something called the quit off.
      setTimeout(() => {
        quitting = false;
        if (!disposing) lati?.engine.resume();
      }, 5000).unref();
    });
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

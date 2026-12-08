import path from "node:path";
import { pathToFileURL } from "node:url";
import { BrowserWindow, Menu, app, clipboard, dialog, ipcMain, nativeTheme, safeStorage, session, shell } from "electron";
import { IPC_EVENT, IPC_INVOKE, type RpcMethod, type ServerEvent } from "@lati/contracts";
import { Antigravity, ClaudeProvider } from "@lati/providers";
import { Effect, Layer, ManagedRuntime } from "effect";
import { Lati, type LatiApp, RpcError } from "./server/app.ts";
import { loadShellEnv } from "./server/shell-env.ts";

const DEV_URL = app.isPackaged ? undefined : process.env.LATI_DEV_URL;
const isDev = Boolean(DEV_URL);
const INDEX_FILE = path.join(import.meta.dirname, "..", "..", "web", "dist", "index.html");
/** The one document the app may show and accept IPC from (hash routes aside). */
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
// One Lati per Mac: a second process would treat the first one's running jobs as crashed,
// so it exits before any startup code runs (app.quit() alone is asynchronous).
const isPrimary = app.requestSingleInstanceLock();
if (!isPrimary) app.exit(0);
app.on("second-instance", () => showWindow());
let mainWindow: BrowserWindow | null = null;

/** The app window, reopened if it was closed (macOS keeps the app running without one). */
function showWindow(): BrowserWindow | null {
  if (!app.isReady() || !lati) return null;
  if (!mainWindow || mainWindow.isDestroyed()) mainWindow = createWindow();
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.focus();
  return mainWindow;
}
let lati: LatiApp | null = null;

function emit(event: ServerEvent): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send(IPC_EVENT, event);
  }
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
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#121211" : "#efefec",
    show: false,
    webPreferences: {
      preload: path.join(import.meta.dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: true,
    },
  });
  win.once("ready-to-show", () => win.show());
  win.on("closed", () => {
    if (mainWindow === win) mainWindow = null;
  });

  // Links open in the browser; the app window never navigates away.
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

  // Dev tool: LATI_SCREENSHOT=/path.png captures the window once loaded, then quits. Not in packaged builds.
  const shot = app.isPackaged ? undefined : process.env.LATI_SCREENSHOT;
  if (shot) {
    win.webContents.once("did-finish-load", () => {
      setTimeout(async () => {
        // LATI_SCREENSHOT_JS runs in the page first (say, to click an option), so interactive states can be captured.
        const js = process.env.LATI_SCREENSHOT_JS;
        if (js) {
          // A failing script still gets its screenshot (and the app still quits); the error goes to the log.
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
        { label: "New Goal", accelerator: "Cmd+N", click: () => emitNavigate("/") },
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
  // The CSP lives in the built index.html as a meta tag (apps/web/vite.config.ts):
  // header hooks don't apply to file:// pages, so that tag is the source of truth.
  session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  session.defaultSession.setPermissionCheckHandler(() => false);
}

if (isPrimary) app.whenReady().then(async () => {
  // Dev tool: LATI_THEME=dark|light forces a theme for screenshots. Not in packaged builds.
  const theme = app.isPackaged ? undefined : process.env.LATI_THEME;
  nativeTheme.themeSource = theme === "dark" || theme === "light" ? theme : "system";
  hardenSessions();
  buildMenu();

  // Read the login-shell PATH in the background; the window doesn't wait for it.
  const env = Effect.runPromise(loadShellEnv(process.env));
  const dataDir = process.env.LATI_DATA_DIR ?? path.join(app.getPath("userData"), "data");
  // The server is built with its runtime (database opened, interrupted work recovered, the provider detected) and
  // closed with it when Lati quits.
  const runtime = ManagedRuntime.make(
    Lati.layer({
      dataDir,
      env,
      host: {
        homeDir: app.getPath("home"),
        copyText: (text) => clipboard.writeText(text),
        // Only Google's sign-in page (the Antigravity sign-in), only over https.
        openExternal: async (url) => {
          if (!url.startsWith("https://accounts.google.com/")) throw new Error("Lati only opens Google's sign-in page here.");
          await shell.openExternal(url);
        },
        // The proxy token is kept encrypted with the macOS Keychain.
        secrets: {
          encrypt: async (plain) => {
            if (!(await safeStorage.isAsyncEncryptionAvailable())) throw new Error("The Keychain isn't available to store the token.");
            return (await safeStorage.encryptStringAsync(plain)).toString("base64");
          },
          decrypt: async (cipher) => (await safeStorage.decryptStringAsync(Buffer.from(cipher, "base64"))).result,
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
  lati = await runtime.runPromise(Lati.use((server) => Effect.succeed(server)));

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
      // A call that couldn't be made (bad input, Lati closing) is expected; anything a handler threw is logged.
      if (!(error instanceof RpcError)) console.error(`[lati] ${method} failed:`, error);
      return { ok: false, error: message };
    }
  });

  mainWindow = createWindow();

  // On the way out (after any running turns were stopped): stop the engine and close the database. Every quit
  // request waits for that one cleanup, then the app exits. It exits rather than calling quit() again: a quit
  // started again after will-quit was prevented never finished (the windows were gone, the process stayed).
  let disposing: Promise<void> | null = null;
  app.on("will-quit", (event) => {
    event.preventDefault();
    disposing ??= runtime.dispose().finally(() => app.exit(0));
  });

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) showWindow();
  });

  // Quitting mid-step: stop running turns (closing the Claude Code process), let them record
  // themselves as stopped, then quit. Queued inputs stay queued for the next launch.
  let quitting = false;
  app.on("before-quit", (event) => {
    if (quitting || !lati?.engine.anyRunning()) return;
    event.preventDefault();
    quitting = true;
    void lati.engine.shutdown().finally(() => {
      app.quit();
      // Still running a few seconds later means something called the quit off: carry on.
      setTimeout(() => {
        quitting = false;
        // Not once Lati is closing for good (the engine refuses then too).
        if (!disposing) lati?.engine.resume();
      }, 5000).unref();
    });
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

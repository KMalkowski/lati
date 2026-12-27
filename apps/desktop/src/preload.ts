import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";
import type { LatiBridge, ServerEvent } from "@lati/contracts";

// Copied from contracts, so the sandboxed preload imports only electron at runtime.
const IPC_INVOKE = "lati:invoke";
const IPC_EVENT = "lati:event";

const bridge: LatiBridge & { onNavigate(listener: (to: string) => void): () => void } = {
  platform: process.platform,
  owner: true,
  invoke: (method, input) => ipcRenderer.invoke(IPC_INVOKE, method, input),
  onEvent: (listener) => {
    const handler = (_event: IpcRendererEvent, payload: ServerEvent) => listener(payload);
    ipcRenderer.on(IPC_EVENT, handler);
    return () => ipcRenderer.removeListener(IPC_EVENT, handler);
  },
  onNavigate: (listener) => {
    const handler = (_event: IpcRendererEvent, to: string) => listener(to);
    ipcRenderer.on("lati:navigate", handler);
    return () => ipcRenderer.removeListener("lati:navigate", handler);
  },
};

// Runs in every frame. Page rules can't block WebRTC, the one way a tutor-written visual could reach the network,
// and nothing in Lati uses it, so it goes before any page script runs.
contextBridge.executeInMainWorld({
  func: () => {
    for (const name of Object.getOwnPropertyNames(window)) {
      if (/^(webkit)?RTC/.test(name)) delete (window as unknown as Record<string, unknown>)[name];
    }
  },
});

// Only the app's own page gets the bridge, never a frame inside it.
if (window === window.top) contextBridge.exposeInMainWorld("lati", bridge);

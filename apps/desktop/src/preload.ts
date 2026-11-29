import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";
import type { LatiBridge, ServerEvent } from "@lati/contracts";

// Duplicated from contracts so the sandboxed preload bundle has no runtime imports beyond electron.
const IPC_INVOKE = "lati:invoke";
const IPC_EVENT = "lati:event";

const bridge: LatiBridge & { onNavigate(listener: (to: string) => void): () => void } = {
  platform: process.platform,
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

contextBridge.exposeInMainWorld("lati", bridge);

import type { LatiBridge, RpcInput, RpcMethod, RpcOutputs, ServerEvent } from "@lati/contracts";
import { useCallback, useEffect, useRef, useState } from "react";
import { remote, remoteBridge } from "./remote.ts";
import { webBridge } from "./web-bridge.ts";

declare global {
  interface Window {
    lati?: LatiBridge & { onNavigate?(listener: (to: string) => void): () => void };
  }
}

export { remote };
const web = window.lati || remote ? null : webBridge();
export const bridge: Window["lati"] | null = window.lati ?? (remote ? remoteBridge : web);

export const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export async function rpc<M extends RpcMethod>(method: M, input: RpcInput<M>): Promise<RpcOutputs[M]> {
  if (!bridge) throw new Error("Lati's desktop app isn't connected.");
  const res = await bridge.invoke(method, input);
  if (!res.ok) throw new Error(res.error);
  return res.value;
}

type Listener = (event: ServerEvent) => void;
const listeners = new Set<Listener>();
bridge?.onEvent((event) => {
  for (const l of listeners) l(event);
});

// Run when the web event stream reopens: events before that were missed.
const reloads = new Set<() => void>();
web?.onConnect(() => {
  for (const reload of reloads) reload();
});

export function useServerEvent(listener: Listener): void {
  const ref = useRef(listener);
  ref.current = listener;
  useEffect(() => {
    const l: Listener = (e) => ref.current(e);
    listeners.add(l);
    return () => {
      listeners.delete(l);
    };
  }, []);
}

// Keeps the last value while refetching, so views don't flash.
export function useRpc<M extends RpcMethod>(
  method: M,
  input: RpcInput<M> | null,
  refreshOn: (event: ServerEvent) => boolean,
): { data: RpcOutputs[M] | undefined; error: string | null; reload: () => void } {
  const [data, setData] = useState<RpcOutputs[M] | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const key = input === null ? null : JSON.stringify(input);
  const seq = useRef(0);

  const load = useCallback(() => {
    if (key === null) return;
    const mine = ++seq.current;
    rpc(method, JSON.parse(key) as RpcInput<M>)
      .then((value) => {
        if (mine === seq.current) {
          setData(value);
          setError(null);
        }
      })
      .catch((e: unknown) => {
        if (mine === seq.current) setError(errorText(e));
      });
  }, [method, key]);

  useEffect(() => {
    setData(undefined);
    load();
    reloads.add(load);
    if (remote) window.addEventListener("lati:reconnected", load);
    return () => {
      reloads.delete(load);
      if (remote) window.removeEventListener("lati:reconnected", load);
    };
  }, [load]);

  useServerEvent((event) => {
    if (refreshOn(event)) load();
  });

  return { data, error, reload: load };
}

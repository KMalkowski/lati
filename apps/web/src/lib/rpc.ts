import type { LatiBridge, RpcInput, RpcMethod, RpcOutputs, ServerEvent } from "@lati/contracts";
import { useCallback, useEffect, useRef, useState } from "react";
import { webBridge } from "./web-bridge.ts";

declare global {
  interface Window {
    lati?: LatiBridge & { onNavigate?(listener: (to: string) => void): () => void };
  }
}

const web = window.lati ? null : webBridge();
export const bridge: Window["lati"] | null = window.lati ?? web;

export class RpcError extends Error {}

export async function rpc<M extends RpcMethod>(method: M, input: RpcInput<M>): Promise<RpcOutputs[M]> {
  if (!bridge) throw new RpcError("Lati's desktop app isn't connected.");
  const res = await bridge.invoke(method, input);
  if (!res.ok) throw new RpcError(res.error);
  return res.value;
}

type Listener = (event: ServerEvent) => void;
const listeners = new Set<Listener>();
bridge?.onEvent((event) => {
  for (const l of listeners) l(event);
});

/** Refetches for every view on screen, for when events were missed (web only). */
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

/**
 * Fetches `method(input)` and refetches when a server event matches
 * `refreshOn`. Keeps the last value while refetching, so views don't flash.
 */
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
        if (mine === seq.current) setError(e instanceof Error ? e.message : String(e));
      });
  }, [method, key]);

  useEffect(() => {
    setData(undefined);
    load();
    reloads.add(load);
    return () => {
      reloads.delete(load);
    };
  }, [load]);

  useServerEvent((event) => {
    if (refreshOn(event)) load();
  });

  return { data, error, reload: load };
}

/** Wraps an action with a busy flag and an error message. */
export function useAction<A extends unknown[], R>(fn: (...args: A) => Promise<R>) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = useCallback(
    async (...args: A): Promise<R | undefined> => {
      setBusy(true);
      setError(null);
      try {
        return await fn(...args);
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
        return undefined;
      } finally {
        setBusy(false);
      }
    },
    [fn],
  );
  return { run, busy, error, setError };
}

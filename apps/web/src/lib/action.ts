import { useCallback, useRef, useState } from "react";
import { errorText } from "./rpc.ts";
import { toast } from "./toast.ts";

/**
 * Something the learner asked for. A failure is always shown: as a toast, or by the caller from `error` when "inline".
 * `run` never rejects; it resolves to whether it worked.
 */
export function useAction<A extends unknown[]>(fn: (...args: A) => Promise<unknown>, show: "toast" | "inline" = "toast") {
  const [running, setRunning] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const latest = useRef(fn);
  latest.current = fn;
  const run = useCallback(
    async (...args: A): Promise<boolean> => {
      setRunning((n) => n + 1);
      setError(null);
      try {
        await latest.current(...args);
        return true;
      } catch (e) {
        if (show === "inline") setError(errorText(e));
        else toast(errorText(e));
        return false;
      } finally {
        setRunning((n) => n - 1);
      }
    },
    [show],
  );
  return { run, busy: running > 0, error, setError };
}

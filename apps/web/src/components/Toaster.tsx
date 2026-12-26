import { useEffect, useState } from "react";
import { onToast } from "../lib/toast.ts";

let next = 0;

export function Toaster() {
  const [items, setItems] = useState<{ id: number; text: string }[]>([]);
  useEffect(
    () =>
      onToast((text) => {
        const id = ++next;
        setItems((cur) => [...cur.slice(-2), { id, text }]);
        setTimeout(() => setItems((cur) => cur.filter((t) => t.id !== id)), Math.max(2600, text.length * 60));
      }),
    [],
  );
  return (
    <div aria-live="polite" className="pointer-events-none absolute inset-x-4 top-[64px] z-40 flex flex-col items-center gap-2">
      {items.map((t) => (
        <div key={t.id} className="rise max-w-[min(440px,100%)] rounded-2xl bg-ink px-3.5 py-1.5 text-[12.5px] font-medium text-canvas shadow-lg">
          {t.text}
        </div>
      ))}
    </div>
  );
}

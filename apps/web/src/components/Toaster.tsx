import { useEffect, useState } from "react";

let push: ((text: string) => void) | null = null;
let next = 0;

/** A short confirmation, centred over the main column just under its header ("Chat ID copied"). */
export function toast(text: string): void {
  push?.(text);
}

export function Toaster() {
  const [items, setItems] = useState<{ id: number; text: string }[]>([]);
  useEffect(() => {
    push = (text) => {
      const id = ++next;
      setItems((cur) => [...cur.slice(-2), { id, text }]);
      setTimeout(() => setItems((cur) => cur.filter((t) => t.id !== id)), 2600);
    };
    return () => {
      push = null;
    };
  }, []);
  return (
    <div aria-live="polite" className="pointer-events-none absolute inset-x-4 top-[64px] z-40 flex flex-col items-center gap-2">
      {items.map((t) => (
        <div key={t.id} title={t.text} className="rise max-w-[min(440px,100%)] truncate rounded-full bg-ink px-3.5 py-1.5 text-[12.5px] font-medium text-canvas shadow-lg">
          {t.text}
        </div>
      ))}
    </div>
  );
}

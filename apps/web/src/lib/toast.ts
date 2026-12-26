type Push = (text: string) => void;
let push: Push | null = null;

export function toast(text: string): void {
  push?.(text);
}

export function onToast(listener: Push): () => void {
  push = listener;
  return () => {
    push = null;
  };
}

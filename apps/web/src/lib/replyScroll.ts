function contentTop(viewport: HTMLElement, element: Element) {
  return element.getBoundingClientRect().top - viewport.getBoundingClientRect().top + viewport.scrollTop;
}

function reserveSpace(viewport: HTMLElement, position: number) {
  const content = viewport.firstElementChild as HTMLElement;
  content.style.minHeight = `${Math.ceil(position + viewport.clientHeight)}px`;
  viewport.scrollTop = position;
}

// Leave some of the question above the reply. Reserve the rest of the viewport
// before scrolling so even a one-line reply can grow in place.
export function revealReply(viewport: HTMLElement, reply: Element) {
  const top = contentTop(viewport, reply);
  const context = Math.min(160, viewport.clientHeight / 4);
  reserveSpace(viewport, Math.max(0, top - context));
}

// The lesson title arrives with the card. Compensate for it only if the
// reader has reached this reply, keeping any scrolling they've done.
export function trackReply(viewport: HTMLElement, reply: Element) {
  let top = contentTop(viewport, reply);
  return (body: Element) => {
    const next = contentTop(viewport, body);
    if (viewport.scrollTop + viewport.clientHeight > top) {
      reserveSpace(viewport, Math.max(0, viewport.scrollTop + next - top));
    }
    top = next;
  };
}

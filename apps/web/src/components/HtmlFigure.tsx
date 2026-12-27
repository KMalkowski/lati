import { Maximize2, X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import type { HtmlVisual } from "../lib/visual.ts";
import { MAX_HEIGHT, MAX_RESIZES, frameDocument, frameMessage, frameUrl, inlineHeight, readTheme } from "../lib/visual-frame.ts";

/** The frame's bridge posts every second. Silence this long means its page hung, crashed or never loaded. */
const SILENCE_MS = 6000;

/** A page the tutor wrote, run in a locked frame: scripts only, no network, no way to reach the app. */
export function HtmlFigure({ data }: { data: HtmlVisual }) {
  return <Attempts key={data.html} data={data} />;
}

function Attempts({ data }: { data: HtmlVisual }) {
  const [attempt, setAttempt] = useState(0);
  const [failed, setFailed] = useState(false);
  if (!failed) return <Live key={attempt} data={data} onFail={() => setFailed(true)} />;
  return (
    <figure data-visual="failed" className="my-6 rounded-2xl bg-raised p-5 text-[14px]">
      <figcaption className="font-reading text-[23px] leading-tight tracking-tight">{data.title}</figcaption>
      <p className="mt-2 text-ink-2">
        This visual couldn't be shown.{" "}
        <button type="button" className="tap-area text-accent hover:underline" onClick={() => { setAttempt(attempt + 1); setFailed(false); }}>Try again</button>
      </p>
    </figure>
  );
}

function Live({ data, onFail }: { data: HtmlVisual; onFail: () => void }) {
  const id = useId();
  const figure = useRef<HTMLElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const [content, setContent] = useState<number | null>(null);
  const [looping, setLooping] = useState(false);
  const [full, setFull] = useState(false);
  /** The room the figure keeps in the lesson while it is full screen, so nothing below it moves. */
  const [hold, setHold] = useState(0);
  const scroll = full || looping || (content ?? 0) > MAX_HEIGHT;

  const enter = () => {
    const el = dialog.current!;
    setHold(figure.current!.offsetHeight);
    // The same element goes to the top layer. Moving the frame in the page would reload it and lose its state.
    el.removeAttribute("open");
    el.showModal();
    setFull(true);
  };
  const leave = () => {
    const el = dialog.current;
    if (!el || (el.open && !el.matches(":modal"))) return;
    el.close();
    el.setAttribute("open", "");
    setFull(false);
    setHold(0);
    toggle.current?.focus({ preventScroll: true });
  };

  const live = useRef({ full, leave, onFail });
  live.current = { full, leave, onFail };

  useEffect(() => {
    const el = frame.current!;
    let sent = false;
    let seen = false;
    let empty = false;
    const start = Date.now();
    let heard = start;
    let tick = start;
    let resizes: number[] = [];
    let stuck = false;
    const post = (message: object) => el.contentWindow?.postMessage(message, "*");
    const fail = () => live.current.onFail();

    const onMessage = (event: MessageEvent) => {
      if (event.source !== el.contentWindow) return;
      const message = frameMessage(event.data);
      if (!message) return;
      heard = Date.now();
      if (message.lati === "ready") {
        // A second one is the visual reloading its own frame: its state is gone, and it could go on forever.
        if (sent) return fail();
        sent = true;
        post({ lati: "document", html: frameDocument(data.html, readTheme()) });
      } else if (message.lati === "height") {
        seen = true;
        empty = message.height === 0;
        if (stuck || live.current.full) return;
        resizes = resizes.filter((at) => heard - at < 1000);
        resizes.push(heard);
        if (resizes.length > MAX_RESIZES) {
          stuck = true;
          setLooping(true);
        } else setContent(message.height);
      } else if (message.lati === "loaded") {
        if (empty && el.clientWidth > 0) fail();
      } else if (message.lati === "error") fail();
      else if (message.lati === "escape") live.current.leave();
    };
    const watchdog = setInterval(() => {
      const now = Date.now();
      // Timers that stalled (a hidden tab, a sleeping Mac) say nothing about the frame.
      if (document.hidden || now - tick > 3000) heard = now;
      else if (now - heard > SILENCE_MS || (!seen && now - start > SILENCE_MS)) fail();
      tick = now;
    }, 1000);
    const dark = matchMedia("(prefers-color-scheme: dark)");
    const onTheme = () => post({ lati: "theme", vars: readTheme() });

    window.addEventListener("message", onMessage);
    dark.addEventListener("change", onTheme);
    el.src = frameUrl();
    return () => {
      window.removeEventListener("message", onMessage);
      dark.removeEventListener("change", onTheme);
      clearInterval(watchdog);
    };
  }, [data.html]);

  useEffect(() => {
    frame.current?.contentWindow?.postMessage({ lati: "frame", fullscreen: full, scroll }, "*");
  }, [full, scroll]);

  return (
    <figure ref={figure} aria-labelledby={id} data-visual={content === null ? "loading" : "shown"} className="my-6 text-[14px]" style={hold ? { minHeight: hold } : undefined}>
      <dialog
        ref={dialog}
        open
        role={full ? undefined : "group"}
        aria-labelledby={id}
        className="html-visual"
        onCancel={(event) => { event.preventDefault(); leave(); }}
        onClose={() => { if (!dialog.current?.open) leave(); }}
        onMouseDown={(event) => { if (event.target === event.currentTarget) leave(); }}
      >
        <div className={"html-visual-panel" + (full ? " shadow-2xl" : "")}>
          <div className="mb-4 flex items-start gap-3">
            <h3 id={id} className="min-w-0 flex-1 font-reading text-[23px] leading-tight tracking-tight">{data.title}</h3>
            <button ref={toggle} type="button" aria-label={full ? "Close full screen" : "Open full screen"} title={full ? "Close (Esc)" : "Full screen"}
              className="tap-area -m-1 shrink-0 rounded-lg p-1.5 text-ink-2 hover:bg-line hover:text-ink" onClick={full ? leave : enter}>
              {full ? <X size={16} /> : <Maximize2 size={16} />}
            </button>
          </div>
          <div className="html-visual-frame" style={{ height: inlineHeight(content ?? 120) }}>
            {content === null && <p className="absolute inset-0 grid place-items-center text-ink-2">Preparing a visual…</p>}
            <iframe ref={frame} title={data.title} sandbox="allow-scripts" allow="" referrerPolicy="no-referrer" className={content === null ? "opacity-0" : undefined} />
          </div>
        </div>
      </dialog>
    </figure>
  );
}

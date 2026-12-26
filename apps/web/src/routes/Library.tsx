import type { LibraryEntry } from "@lati/contracts";
import { Link, useRouterState } from "@tanstack/react-router";
import { ArrowUpRight, Bookmark, ChevronRight, Search } from "lucide-react";
import { useDeferredValue, useMemo, useState } from "react";
import { Annotation } from "../components/Annotation.tsx";
import { Markdown } from "../lib/markdown.tsx";
import { useRpc } from "../lib/rpc.ts";
import { NavButton } from "../components/MobileNav.tsx";
import { unescapeNewlines } from "../lib/unescape.ts";
import { LessonFigure } from "../components/LessonFigure.tsx";
import { SampleLab } from "../components/SampleLab.tsx";
import { lessonVisuals, type LessonVisual } from "../lib/visual.ts";

function visualsFor(e: LibraryEntry) {
  return [
    ...lessonVisuals(e.lesson),
    ...e.cards.flatMap((card) => [card.material, card.feedback, card.modelSolution]
      .flatMap((text) => text?.includes("```lati") ? lessonVisuals(unescapeNewlines(text)) : [])),
  ];
}

const filters = {
  All: () => true,
  Visuals: (_e: LibraryEntry, visuals: LessonVisual[]) => visuals.length > 0,
  Saved: (e: LibraryEntry) => e.saved,
  Notes: (e: LibraryEntry) => !!e.note,
  Mistakes: (e: LibraryEntry) => e.cards.some((c) => c.verdict === "wrong" || c.verdict === "partial"),
  Examples: (e: LibraryEntry) => e.cards.some((c) => c.modelSolution || c.material) || e.lesson.includes("```lati"),
};

export function LibraryPage() {
  const hash = useRouterState({ select: (state) => state.location.hash });
  return <LibraryContent key={hash} initial={hash === "visuals" ? "Visuals" : "All"} />;
}

function LibraryContent({ initial }: { initial: keyof typeof filters }) {
  const { data, error, reload } = useRpc("study.library", {}, (e) => e.type === "chats.changed");
  const [filter, pick] = useState(initial);
  const [query, search] = useState("");
  const q = useDeferredValue(query.trim().toLowerCase());
  const [limit, setLimit] = useState(20);
  const indexed = useMemo(() => data?.map((e) => ({ e, visuals: visualsFor(e) })), [data]);
  const entries = indexed?.filter(({ e, visuals }) => filters[filter](e, visuals) && (!q || [e.title, e.note, e.lesson, ...visuals.map((v) => v.title),
    ...e.cards.flatMap((c) => [c.material, c.question, c.answer?.choice, c.answer?.text, c.answer?.reasoning, c.modelSolution, c.feedback])]
    .some((value) => value?.toLowerCase().includes(q))));
  return (
    <div className="flex h-full flex-col">
      <div className="drag flex h-[52px] shrink-0 items-center px-2 max-md:h-14"><NavButton /></div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-[780px] px-8 pt-5 pb-12 max-md:px-4 max-md:pt-1 max-md:pb-[max(3rem,env(safe-area-inset-bottom))]">
          <h1 className="reading-title">Library</h1>
          <p className="mt-1 text-[13px] text-ink-2">Revisit a lesson or try an experiment again.</p>
          <label className="mt-5 flex items-center gap-2 rounded-xl border border-line bg-surface px-3 py-2.5 focus-within:border-accent focus-within:ring-2 focus-within:ring-accent/15">
            <Search size={16} className="text-ink-3" />
            <input aria-label="Search library" type="search" className="min-w-0 flex-1 text-sm outline-none!" placeholder="Search lessons, answers and notes" value={query} onChange={(e) => { search(e.target.value); setLimit(20); }} />
          </label>
          <div className="my-4 flex flex-wrap gap-1 max-md:-mx-4 max-md:flex-nowrap max-md:overflow-x-auto max-md:px-4 max-md:[scrollbar-width:none]">{(Object.keys(filters) as (keyof typeof filters)[]).map((key) =>
            <button key={key} className="shrink-0 rounded-lg px-3 py-1.5 text-[13px] text-ink-2 hover:bg-raised max-md:py-2 max-md:text-[14px] aria-pressed:bg-accent-soft aria-pressed:text-accent" aria-pressed={filter === key} onClick={() => { pick(key); setLimit(20); }}>{key}</button>)}</div>
          {error && <p className="text-warn">{error}</p>}
          {entries?.length === 0 && <p className="py-5 text-sm text-ink-2">{q ? "No matches. Try a different search." : filter === "Visuals" ? "Diagrams from your lessons will appear here." : data?.length ? "Nothing here yet. Try All." : "Your first lesson will appear here."}</p>}
          {entries?.slice(0, limit).map(({ e, visuals }) =>
            <LibraryRow key={e.messageId} entry={e} visuals={visuals} gallery={filter === "Visuals"} reload={reload} />)}
          {filter === "Visuals" && !q && entries && (entries.length === 0 ? <SampleLab /> :
            <details className="my-4"><summary className="cursor-pointer text-sm text-accent">Sample experiments</summary><SampleLab /></details>)}
          {entries && entries.length > limit && <button className="text-sm text-accent max-md:mt-2 max-md:min-h-11" onClick={() => setLimit(limit + 20)}>Show more</button>}
        </div>
      </div>
    </div>
  );
}

function LibraryRow({ entry: e, visuals, gallery, reload }: {
  entry: LibraryEntry; visuals: LessonVisual[]; gallery: boolean; reload: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const preview = e.note || e.lesson.split("```")[0]?.trim() || visuals[0]?.title || e.cards[0]?.question || "View lesson";
  return (
    <article className="border-b border-line py-4">
      <div className="flex items-center justify-between gap-3 text-xs text-ink-2">
        <Link to="/chat/$chatId" params={{ chatId: e.chatId }} hash={e.messageId} className="inline-flex min-w-0 items-center gap-1 font-medium text-accent hover:underline">
          <span className="truncate">{e.title}</span><ArrowUpRight size={13} className="shrink-0" />
        </Link>
        {e.saved && <Bookmark aria-label="Saved" size={13} className="ml-auto shrink-0 fill-accent text-accent" />}
        <time className="shrink-0">{new Date(e.createdAt).toLocaleDateString()}</time>
      </div>
      {gallery && visuals.map((visual, i) => <LessonFigure key={i} data={visual} />)}
      {!gallery && <button type="button" className="mt-2 flex w-full items-start gap-3 text-left hover:text-accent" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        <span className="line-clamp-2 min-w-0 flex-1 text-[15px] leading-relaxed break-words">{expanded ? "Close lesson" : preview.replace(/^(?:#+ |> )|[*_`]/gm, "")}</span>
        <ChevronRight className={"mt-1 shrink-0 text-ink-2 " + (expanded ? "rotate-90" : "")} size={16} />
      </button>}
      {expanded && !gallery && <div className="mt-4">
            {e.lesson && <Markdown text={e.lesson} />}
            {e.cards.map((c, i) => <section key={i} className="my-3 space-y-2 rounded-lg bg-raised p-3 text-[13px]">
              <p className={c.verdict === "correct" ? "text-known" : "text-parked"}>{!c.verdict ? "Saved question" : c.verdict === "correct" ? "Correct" : c.verdict === "partial" ? "Partly right" : "Worth revisiting"}</p>
              {c.material && <Markdown text={unescapeNewlines(c.material)} />}
              <Markdown text={unescapeNewlines(c.question)} />
              {c.answer && <p className="selectable whitespace-pre-wrap text-ink-2">Your answer · {[c.answer?.choice, c.answer?.text, c.answer?.reasoning].filter(Boolean).join(" ") || (c.answer?.reveal ? "Asked for the solution" : "I don’t know")}</p>}
              {c.feedback && <Markdown text={unescapeNewlines(c.feedback)} />}
              {c.modelSolution && <details><summary className="cursor-pointer font-medium text-accent">Worked answer</summary><Markdown text={unescapeNewlines(c.modelSolution)} /></details>}
            </section>)}
      </div>}
      <div hidden={!gallery && !expanded}><Annotation entry={e} reload={reload} /></div>
    </article>
  );
}

import type { ClaudeConnection, Effort, ImportResult, PromptView, ServerEvent, Settings, TutorModel } from "@lati/contracts";
import { CheckCircle2, CircleAlert, Download, FileJson, RefreshCw, RotateCcw } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { cx } from "../lib/format.ts";
import { rpc, useAction, useRpc } from "../lib/rpc.ts";

const MODELS: { id: TutorModel; label: string; note: string }[] = [
  { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5", note: "Recommended: strong teaching, light on your limits" },
  { id: "claude-opus-5-5", label: "Claude Opus 5.5", note: "Deepest reasoning, uses your limits fastest" },
  { id: "claude-haiku-5-5", label: "Claude Haiku 5.5", note: "Fastest; best for light topics" },
];

/** For quick questions, speed matters most. */
const QUICK_NOTES: Record<TutorModel, string> = {
  "claude-haiku-5-5": "Recommended: answers in a few seconds",
  "claude-sonnet-5-5": "Slower, more careful answers",
  "claude-opus-5-5": "Slowest; rarely needed for a quick question",
};

const EFFORTS: { id: Effort; label: string }[] = [
  { id: "auto", label: "Auto" },
  { id: "low", label: "Low" },
  { id: "medium", label: "Medium" },
  { id: "high", label: "High" },
  { id: "xhigh", label: "Extra high" },
  { id: "max", label: "Max" },
];

const refresh = (e: ServerEvent) => e.type === "providers.changed" || e.type === "graph.changed";

export function SettingsPage() {
  const { data, reload } = useRpc("app.bootstrap", {}, refresh);
  const claude = data?.providers.find((p) => p.id === "claude");
  const refreshProviders = useAction(() => rpc("providers.refresh", {}));
  const save = useAction((patch: Partial<Pick<Settings, "tutorModel" | "tutorEffort" | "quickModel" | "quickEffort">>) => rpc("settings.save", patch));
  const saveAndReload = async (patch: Parameters<typeof save.run>[0]) => {
    await save.run(patch);
    reload();
  };

  return (
    <div className="flex h-full flex-col">
      <header className="drag flex h-[52px] shrink-0 items-center border-b border-line/70 px-5">
        <h1 className="text-[13.5px] font-medium text-ink">Settings</h1>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-[760px] space-y-10 px-6 py-8">
          <Section
            title="AI provider"
            description="Lati runs the Claude Code you already have installed, either signed in to your Claude account or pointed at your own proxy (such as CLIProxyAPI). Usage counts against your plan, not Lati."
          >
            <div className="flex items-start gap-3 rounded-xl border border-line bg-surface p-4">
              {claude?.installed && claude.authenticated !== false ? (
                <CheckCircle2 size={18} className="mt-0.5 shrink-0 text-known" />
              ) : (
                <CircleAlert size={18} className="mt-0.5 shrink-0 text-parked" />
              )}
              <div className="min-w-0 flex-1 text-[13px]">
                <div className="font-medium text-ink">Claude Code {claude?.version && <span className="font-normal text-ink-3">v{claude.version}</span>}</div>
                <div className="mt-0.5 text-ink-2">
                  {!claude
                    ? "Checking…"
                    : !claude.installed
                      ? claude.message
                      : claude.authenticated === false
                        ? claude.message
                        : claude.via === "proxy"
                          ? `Connected through your proxy · ${claude.proxyUrl ?? ""}`
                          : `Connected through your Claude account${claude.authenticated === null ? " (sign-in not confirmed)" : ""}`}
                </div>
                {claude?.path && <div className="selectable mt-1 font-mono text-[11.5px] text-ink-3">{claude.path}</div>}
              </div>
              <button
                type="button"
                onClick={() => void refreshProviders.run()}
                disabled={refreshProviders.busy}
                className="inline-flex items-center gap-1.5 rounded-lg border border-line px-2.5 py-1 text-[12.5px] text-ink-2 transition hover:text-ink"
              >
                <RefreshCw size={12} className={cx(refreshProviders.busy && "animate-spin")} /> Check again
              </button>
            </div>
            {data && <Connection settings={data.settings} onSaved={reload} />}
            <p className="mt-2 text-[12px] text-ink-3">Codex and Antigravity come next. The tutor runs in an empty folder with file and command tools turned off. It can search and read the web, and use Lati's graph tools.</p>
          </Section>

          <Section title="Tutor" description="Drafts goals, finds where you are, teaches, runs practice and grades. Higher reasoning thinks longer before each reply and uses your limits faster.">
            {data && (
              <ModelPicker
                name="tutor"
                model={data.settings.tutorModel}
                effort={data.settings.tutorEffort}
                onModel={(tutorModel) => void saveAndReload({ tutorModel })}
                onEffort={(tutorEffort) => void saveAndReload({ tutorEffort })}
              />
            )}
          </Section>

          <Section title="Quick questions" description="Answers “Ask” on a card: a small, separate chat about that question. A fast model keeps it snappy; the tutor's lesson isn't touched.">
            {data && (
              <ModelPicker
                name="quick"
                notes={QUICK_NOTES}
                model={data.settings.quickModel}
                effort={data.settings.quickEffort}
                onModel={(quickModel) => void saveAndReload({ quickModel })}
                onEffort={(quickEffort) => void saveAndReload({ quickEffort })}
              />
            )}
          </Section>

          <ImportSection claimCount={data?.claimCount ?? 0} />

          <PromptsSection />

          <Section title="Your data" description="Everything stays on this Mac in a local SQLite database. Export it any time.">
            <ExportRow dataDir={data?.dataDir ?? ""} />
          </Section>

          <AboutSection />
        </div>
      </div>
    </div>
  );
}

function ModelPicker(props: { name: string; notes?: Record<TutorModel, string>; model: TutorModel; effort: Effort; onModel: (m: TutorModel) => void; onEffort: (e: Effort) => void }) {
  return (
    <div className="space-y-3">
      <div className="grid gap-2">
        {MODELS.map((m) => (
          <label
            key={m.id}
            className={cx(
              "flex cursor-pointer items-center gap-3 rounded-xl border bg-surface px-4 py-3 transition",
              props.model === m.id ? "border-accent ring-2 ring-accent/15" : "border-line hover:border-line-strong",
            )}
          >
            <input type="radio" name={`${props.name}-model`} checked={props.model === m.id} onChange={() => props.onModel(m.id)} className="accent-[var(--color-accent)]" />
            <div>
              <div className="text-[13px] font-medium text-ink">{m.label}</div>
              <div className="text-[12px] text-ink-2">{props.notes?.[m.id] ?? m.note}</div>
            </div>
          </label>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <span id={`${props.name}-effort`} className="text-[12.5px] text-ink-2">
          Reasoning
        </span>
        <div role="radiogroup" aria-labelledby={`${props.name}-effort`} className="flex overflow-hidden rounded-lg border border-line-strong">
          {EFFORTS.map((e, i) => (
            <button
              key={e.id}
              type="button"
              role="radio"
              aria-checked={props.effort === e.id}
              onClick={() => props.onEffort(e.id)}
              className={cx(
                "px-2.5 py-1 text-[12px] transition",
                i > 0 && "border-l border-line",
                props.effort === e.id ? "bg-accent text-accent-ink" : "text-ink-2 hover:bg-raised hover:text-ink",
              )}
            >
              {e.label}
            </button>
          ))}
        </div>
        <span className="text-[11.5px] text-ink-3">Auto uses Claude Code's default for the model.</span>
      </div>
    </div>
  );
}

function Section({ title, description, children, id }: { title: string; description?: string; children: ReactNode; id?: string }) {
  return (
    <section id={id}>
      <h2 className="text-[15px] font-semibold text-ink">{title}</h2>
      {description && <p className="mt-1 mb-4 text-[13px] leading-relaxed text-ink-2">{description}</p>}
      {children}
    </section>
  );
}

function ImportSection({ claimCount }: { claimCount: number }) {
  const [result, setResult] = useState<ImportResult | null>(null);
  const imp = useAction(async () => {
    const r = await rpc("import.learnHarness", { path: null });
    if (r) setResult(r);
    return r;
  });
  useEffect(() => {
    if (location.hash.includes("import")) document.getElementById("import")?.scrollIntoView({ behavior: "smooth" });
  }, []);
  return (
    <Section
      id="import"
      title="Import from LearnHarness"
      description="Brings in the ideas and links from your LearnHarness graph. Pick its data folder (usually ~/Library/Application Support/LearnHarness/data). Only the graph and chat titles are read, never keys. Re-importing merges; nothing is duplicated."
    >
      <div className="flex items-center gap-3 rounded-xl border border-line bg-surface p-4">
        <Download size={18} className="shrink-0 text-accent" />
        <div className="min-w-0 flex-1 text-[13px]">
          <div className="font-medium text-ink">{claimCount} ideas in your graph</div>
          <div className="text-ink-2">Imported ideas count as taught, not verified. Lati checks them when a goal needs them.</div>
        </div>
        <button
          type="button"
          onClick={() => void imp.run()}
          disabled={imp.busy}
          className="rounded-lg bg-accent px-3 py-1.5 text-[13px] font-medium text-accent-ink transition hover:opacity-90 disabled:opacity-60"
        >
          {imp.busy ? "Importing…" : "Choose folder…"}
        </button>
      </div>
      {imp.error && <p className="mt-2 text-[12.5px] text-warn">{imp.error}</p>}
      {result && (
        <div className="mt-2 rounded-lg bg-known-soft px-3 py-2 text-[12.5px] text-known">
          Added {result.claims} ideas and {result.edges} links from {result.sessions} sessions{result.mergedClaims > 0 ? `; ${result.mergedClaims} were already here` : ""}.
          {result.warnings.length > 0 && <ul className="mt-1 list-disc pl-4 text-ink-2">{result.warnings.map((w) => <li key={w}>{w}</li>)}</ul>}
        </div>
      )}
    </Section>
  );
}

function PromptsSection() {
  const { data, reload } = useRpc("prompts.list", {}, () => false);
  const [selected, setSelected] = useState<PromptView["id"]>("core");
  const current = data?.find((p) => p.id === selected);
  return (
    <Section title="Prompts" description="Every instruction the tutor gets is here. Edit freely; reset any time. Tool rules and stage logic stay in code.">
      <div className="overflow-hidden rounded-xl border border-line bg-surface">
        <div className="flex border-b border-line">
          {data?.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => setSelected(p.id)}
              className={cx(
                "relative px-4 py-2.5 text-[12.5px] transition",
                selected === p.id ? "font-medium text-ink" : "text-ink-3 hover:text-ink-2",
              )}
            >
              {p.title}
              {p.edited && <span className="ml-1 inline-block size-1.5 rounded-full bg-accent align-middle" />}
              {selected === p.id && <span className="absolute inset-x-3 -bottom-px h-0.5 rounded-full bg-accent" />}
            </button>
          ))}
        </div>
        {current && <PromptEditor key={current.id} prompt={current} onSaved={reload} />}
      </div>
    </Section>
  );
}

function PromptEditor({ prompt, onSaved }: { prompt: PromptView; onSaved: () => void }) {
  const [body, setBody] = useState(prompt.body);
  const dirty = body !== prompt.body;
  const save = useAction(async () => {
    await rpc("prompts.save", { id: prompt.id, body });
    onSaved();
  });
  const reset = useAction(async () => {
    const v = await rpc("prompts.reset", { id: prompt.id });
    setBody(v.body);
    onSaved();
  });
  return (
    <div>
      <div className="flex items-center gap-2 px-4 pt-3 text-[12px] text-ink-2">
        {prompt.description}
        {prompt.defaultChanged && <span className="rounded-full bg-parked-soft px-2 py-0.5 text-[11px] text-parked">The default changed since you edited this</span>}
      </div>
      <textarea
        value={body}
        onChange={(e) => setBody(e.target.value)}
        spellCheck={false}
        className="block h-[380px] w-full resize-y bg-transparent px-4 py-3 font-mono text-[12px] leading-relaxed text-ink outline-none"
      />
      <div className="flex items-center gap-2 border-t border-line px-4 py-2.5">
        <button
          type="button"
          disabled={!prompt.edited && !dirty}
          onClick={() => void reset.run()}
          className="inline-flex items-center gap-1.5 text-[12.5px] text-ink-3 transition enabled:hover:text-ink disabled:opacity-40"
        >
          <RotateCcw size={12} /> Reset to default
        </button>
        <button
          type="button"
          disabled={!dirty || save.busy}
          onClick={() => void save.run()}
          className="ml-auto rounded-lg bg-accent px-3 py-1.5 text-[12.5px] font-medium text-accent-ink transition enabled:hover:opacity-90 disabled:bg-sunken disabled:text-ink-3"
        >
          Save
        </button>
      </div>
      {(save.error ?? reset.error) && <p className="px-4 pb-2 text-[12px] text-warn">{save.error ?? reset.error}</p>}
    </div>
  );
}

function ExportRow({ dataDir }: { dataDir: string }) {
  const [saved, setSaved] = useState<string | null>(null);
  const exp = useAction(async () => {
    const r = await rpc("data.export", {});
    if (r) setSaved(r.path);
  });
  return (
    <div className="flex items-center gap-3 rounded-xl border border-line bg-surface p-4">
      <FileJson size={18} className="shrink-0 text-accent" />
      <div className="min-w-0 flex-1 text-[13px]">
        <div className="font-medium text-ink">Export everything</div>
        <div className="selectable truncate font-mono text-[11.5px] text-ink-3">{saved ? `Saved to ${saved}` : dataDir}</div>
      </div>
      <button type="button" onClick={() => void exp.run()} className="rounded-lg border border-line px-3 py-1.5 text-[12.5px] text-ink-2 transition hover:text-ink">
        Export…
      </button>
    </div>
  );
}

function AboutSection() {
  const [reveal, setReveal] = useState(false);
  return (
    <Section title="About">
      <p className="text-[13px] leading-relaxed text-ink-2">
        <button type="button" onClick={() => setReveal((r) => !r)} className="font-medium text-ink" title="Why “Lati”?">
          Lati
        </button>{" "}
        (LAH-tee) is an open-source learning app.{" "}
        {reveal && <span className="rise inline-block text-ink-3">It stands for “Learn A Thing, Idiot”. Said with love.</span>}
      </p>
    </Section>
  );
}

const CONNECTIONS: { id: ClaudeConnection; label: string; note: string }[] = [
  { id: "auto", label: "Automatic", note: "Your Claude account when it's signed in, otherwise your proxy." },
  { id: "account", label: "Claude account", note: "Only the login from running `claude` in a terminal." },
  { id: "proxy", label: "Proxy", note: "Only your proxy, e.g. a CLIProxyAPI server." },
];

/** How Lati reaches Claude, and the proxy's address and token. The token is stored in the Keychain and never shown again. */
function Connection({ settings, onSaved }: { settings: Settings; onSaved: () => void }) {
  const [url, setUrl] = useState(settings.claudeProxyUrl ?? "");
  const [token, setToken] = useState("");
  useEffect(() => setUrl(settings.claudeProxyUrl ?? ""), [settings.claudeProxyUrl]);
  const save = useAction(async (patch: Parameters<typeof rpc<"settings.save">>[1]) => {
    await rpc("settings.save", patch);
    onSaved();
  });
  const dirty = url.trim() !== (settings.claudeProxyUrl ?? "") || token.trim() !== "";
  const saveProxy = async () => {
    await save.run({ claudeProxyUrl: url.trim() || null, ...(token.trim() ? { claudeProxyToken: token.trim() } : {}) });
    setToken("");
  };
  return (
    <div className="mt-3 rounded-xl border border-line bg-surface p-4">
      <div className="text-[12px] font-medium tracking-wide text-ink-3 uppercase">Connection</div>
      <div className="mt-2 grid grid-cols-3 gap-2" role="radiogroup" aria-label="Connection">
        {CONNECTIONS.map((c) => (
          <button
            key={c.id}
            type="button"
            role="radio"
            aria-checked={settings.claudeConnection === c.id}
            onClick={() => void save.run({ claudeConnection: c.id })}
            className={cx(
              "rounded-lg border px-3 py-2 text-left transition",
              settings.claudeConnection === c.id ? "border-accent/60 bg-accent-soft" : "border-line hover:border-line-strong",
            )}
          >
            <div className="text-[13px] font-medium text-ink">{c.label}</div>
            <div className="mt-0.5 text-[11.5px] leading-snug text-ink-3">{c.note}</div>
          </button>
        ))}
      </div>
      {settings.claudeConnection !== "account" && (
        <div className="mt-4 space-y-2.5">
          <label className="block">
            <span className="text-[12px] text-ink-2">Proxy address</span>
            <input
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://my-proxy.example.ts.net:8443"
              spellCheck={false}
              className="mt-1 block w-full rounded-lg border border-line bg-canvas px-3 py-1.5 font-mono text-[12.5px] outline-none placeholder:text-ink-3 focus:border-line-strong"
            />
          </label>
          <label className="block">
            <span className="text-[12px] text-ink-2">Proxy token</span>
            <input
              type="password"
              value={token}
              onChange={(e) => setToken(e.target.value)}
              placeholder={settings.claudeProxyTokenSet ? "Saved in your Keychain · type to replace" : "The proxy's API key"}
              autoComplete="off"
              className="mt-1 block w-full rounded-lg border border-line bg-canvas px-3 py-1.5 font-mono text-[12.5px] outline-none placeholder:text-ink-3 focus:border-line-strong"
            />
          </label>
          <div className="flex items-center gap-2 pt-1">
            <button
              type="button"
              disabled={!dirty || save.busy}
              onClick={() => void saveProxy()}
              className="rounded-lg bg-accent px-3 py-1.5 text-[12.5px] font-medium text-accent-ink transition disabled:opacity-40"
            >
              {save.busy ? "Checking…" : "Save and check"}
            </button>
            {settings.claudeProxyTokenSet && (
              <button type="button" onClick={() => void save.run({ claudeProxyToken: null })} className="rounded-lg px-2.5 py-1.5 text-[12.5px] text-ink-3 hover:text-ink">
                Remove token
              </button>
            )}
            {save.error && <span className="text-[12px] text-warn">{save.error}</span>}
          </div>
          <p className="text-[11.5px] leading-snug text-ink-3">
            Lati passes these to Claude Code as <code className="font-mono">ANTHROPIC_BASE_URL</code> and <code className="font-mono">ANTHROPIC_AUTH_TOKEN</code>, the same way T3 Code does. The token stays encrypted in your Keychain.
          </p>
        </div>
      )}
    </div>
  );
}

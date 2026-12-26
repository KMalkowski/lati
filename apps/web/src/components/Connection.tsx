import { useEffect, useState, type ReactNode } from "react";
import { Laptop, WifiOff } from "lucide-react";
import { connect, deviceName, disconnect, follow, initialConnection, invitation, remote } from "../lib/remote.ts";
import { NavButton } from "./MobileNav.tsx";
import { useAction } from "../lib/action.ts";

export function ConnectionGate({ children }: { children: ReactNode }) {
  const [state, setState] = useState(initialConnection);
  const [opened, setOpened] = useState(false);
  useEffect(() => follow((next) => {
    if (next === "live") setOpened(true);
    setState(next);
  }), []);
  if (!remote) return children;
  if (state === "unpaired") return <Pair />;
  if (!opened) return <div className="grid h-dvh place-items-center bg-canvas p-6 text-center">
    <div><Laptop size={28} className="mx-auto mb-4 text-accent" />
      <h1 className="font-reading text-3xl">{state === "offline" ? "Waiting for your Mac" : "Connecting to Lati…"}</h1>
      {state === "offline" && <p className="mt-3 max-w-sm text-ink-2">Keep Lati open on your Mac and Tailscale connected on both devices. We’ll retry automatically.</p>}
    </div>
  </div>;
  return <div className="flex h-full flex-col">
    {state === "offline" && <p role="status" className="flex items-center justify-center gap-2 bg-parked-soft px-4 py-2 text-sm text-parked"><WifiOff size={15} /> Reconnecting to your Mac…</p>}
    <div className="min-h-0 flex-1">{children}</div>
  </div>;
}

function Pair() {
  const [name, setName] = useState(/iPhone|Android/i.test(navigator.userAgent) ? "My phone" : "My browser");
  const [code, setCode] = useState(invitation ?? "");
  const pair = useAction(() => connect(code, name.trim()), "inline");
  const field = "mt-2 block w-full rounded-xl border border-line-strong bg-surface px-3 py-3 text-base";
  return <main className="grid h-full place-items-center overflow-y-auto bg-canvas px-6 py-10">
    <form className="w-full max-w-sm space-y-5" onSubmit={(e) => { e.preventDefault(); if (!pair.busy) void pair.run(); }}>
      <Laptop className="text-accent" size={30} />
      <h1 className="reading-title">Pair with your Mac</h1>
      <p className="leading-relaxed text-ink-2">This browser gets its own threads. Your Mac runs the tutor and keeps your lessons.</p>
      <label className="block font-medium">Device name<input className={field} required maxLength={48} value={name} onChange={(e) => setName(e.target.value)} /></label>
      <label className="block font-medium">Pairing code<input className={field + " font-mono"} placeholder="From Settings on your Mac" spellCheck={false} autoComplete="off" autoCapitalize="none" required value={code} onChange={(e) => setCode(e.target.value)} /></label>
      {pair.error && <p role="alert" className="text-warn">{pair.error}</p>}
      <button disabled={!name.trim() || !code.trim() || pair.busy} className="w-full rounded-xl bg-accent px-4 py-3 font-medium text-accent-ink disabled:opacity-50">{pair.busy ? "Pairing…" : "Pair this browser"}</button>
      <p className="text-[13px] leading-relaxed text-ink-2">Use a regular browser window. Clearing site data removes access to this workspace.</p>
    </form>
  </main>;
}

export function DeviceSettings() {
  const [confirm, setConfirm] = useState(false);
  const leave = useAction(disconnect, "inline");
  return <div className="mx-auto w-full max-w-xl overflow-auto px-6 py-12">
    <div className="flex items-center gap-3"><NavButton /><h1 className="reading-title">This device</h1></div>
    <p className="mt-6 font-medium">{deviceName}</p>
    <p className="mt-2 leading-relaxed text-ink-2">Your tutor runs on your Mac. Only threads started in this browser appear here. Change provider settings on the Mac.</p>
    {confirm && <p className="mt-6 text-warn">Disconnecting permanently removes access to these threads. Pairing again starts a new workspace.</p>}
    <button className="mt-5 rounded-lg border border-line px-4 py-3 text-danger" disabled={leave.busy} onClick={() => confirm ? void leave.run() : setConfirm(true)}>{confirm ? "Disconnect permanently" : "Disconnect this browser"}</button>
    {confirm && <button className="ml-3 p-3" onClick={() => setConfirm(false)}>Cancel</button>}
    {leave.error && <p role="alert" className="mt-3 text-warn">{leave.error}</p>}
  </div>;
}

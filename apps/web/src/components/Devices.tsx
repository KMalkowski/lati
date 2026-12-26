import type { DeviceStatus, RpcInput } from "@lati/contracts";
import { QRCodeSVG } from "qrcode.react";
import { ChevronDown, Smartphone } from "lucide-react";
import { useEffect, useState } from "react";
import { useAction } from "../lib/action.ts";
import { rpc } from "../lib/rpc.ts";
import { ConfirmDialog } from "./ConfirmDialog.tsx";

const button = "rounded-lg border border-line-strong px-3 py-2 text-[13px] font-medium hover:bg-raised disabled:opacity-50";
const primary = "rounded-lg bg-accent px-3 py-2 text-[13px] font-medium text-accent-ink disabled:opacity-50";

export function Devices() {
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<DeviceStatus>();
  const [remove, setRemove] = useState<DeviceStatus["clients"][number]>();
  const control = useAction(async (input: RpcInput<"devices.control">) => setState(await rpc("devices.control", input)), "inline");
  useEffect(() => {
    let disposed = false;
    const refresh = async () => {
      try {
        const status = await rpc("devices.control", { action: "status" });
        if (!disposed) setState(status);
      } catch { /* An explicit action shows errors inline. */ }
    };
    void refresh();
    const timer = open ? setInterval(refresh, 2000) : undefined;
    return () => { disposed = true; clearInterval(timer); };
  }, [open]);
  const url = state?.url;
  const invite = state?.invite;
  return <section className="rounded-2xl border border-line bg-surface">
    <button className="flex w-full items-center gap-3 p-4 text-left" aria-expanded={open} onClick={() => setOpen(!open)}>
      <Smartphone size={19} className="text-accent" />
      <span className="flex-1 text-[15px] font-semibold">Phone & other devices</span>
      <span className="text-[13px] text-ink-2">{url ? "On · " + state.clients.length + " paired" : state?.error ? "Check connection" : "Off"}</span>
      <ChevronDown size={16} className={open ? "rotate-180" : ""} />
    </button>
    {open && <div className="space-y-4 px-5 pb-5 text-[13px] leading-relaxed">
      <p className="text-ink-2">Keep Lati open and your Mac awake. Connect both devices to the same Tailscale network. Each paired browser has its own threads and uses this Mac’s tutor plan.</p>
      {url && <p className="selectable rounded-lg bg-raised px-3 py-2 font-mono text-xs break-all">{url}</p>}
      <div className="flex flex-wrap gap-2">
        {!url && <button className={primary} disabled={control.busy} onClick={() => void control.run({ action: "start" })}>{control.busy ? "Connecting…" : state?.error ? "Retry connection" : "Turn on device access"}</button>}
        {url && <button className={invite ? button : primary} disabled={control.busy} onClick={() => void control.run({ action: invite ? "cancel" : "invite" })}>{invite ? "Cancel pairing" : "Pair a device"}</button>}
        {state?.enabled && <button className={button} disabled={control.busy} onClick={() => void control.run({ action: "stop" })}>Turn off access</button>}
      </div>
      {(control.error || state?.error) && <p role="alert" className="text-warn">{control.error || state?.error}</p>}
      {url && invite && <div className="flex items-center gap-5 rounded-xl bg-raised p-4">
        <QRCodeSVG value={url + "/#pair=" + invite.code} size={172} marginSize={4} className="shrink-0 rounded-lg" />
        <div>
          <p className="font-medium">Scan with your phone camera</p>
          <p className="mt-1 text-ink-2">Or open the address above and enter this one-time code.</p>
          <p className="selectable my-2 font-mono text-[16px]">{invite.code.match(/.{4}/g)?.join(" ")}</p>
          <p className="text-xs text-ink-2">Expires at {new Date(invite.expires).toLocaleTimeString()}. Keep it private.</p>
        </div>
      </div>}
      {!!state?.clients.length && <ul className="divide-y divide-line">
        {state.clients.map((client) => <li key={client.id} className="flex items-center gap-3 py-3">
          <div className="min-w-0 flex-1"><p className="truncate font-medium">{client.name}</p>
            <p className="text-xs text-ink-2">{client.connected ? "Connected" : "Offline"} · Paired {new Date(client.created).toLocaleDateString()}</p></div>
          <button className="text-danger hover:underline" onClick={() => setRemove(client)}>Revoke</button>
        </li>)}
      </ul>}
      <p className="text-xs text-ink-2">Access starts with Lati until you turn it off. Turning it off stops remote lessons and keeps pairings for later.</p>
    </div>}
    {remove && <ConfirmDialog title={"Revoke access for " + remove.name + "?"} body="This disconnects the browser and stops its tutor. Its data stays on this Mac. Pairing again starts a separate workspace." confirmLabel="Revoke access" busyLabel="Revoking…" onClose={() => setRemove(undefined)}
      onConfirm={async () => setState(await rpc("devices.control", { action: "revoke", id: remove.id }))} />}
  </section>;
}

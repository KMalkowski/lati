// `pnpm web:code` prints a one-time code that signs a device in to the running Lati web server.
// `pnpm web:code --reusable` prints one that works any number of times for 30 days, replacing the last such code.
// `pnpm web:code --sign-out-all` signs every device out and cancels every code.
import { hostname, networkInterfaces } from "node:os";

const port = process.env.LATI_WEB_PORT ?? "5740";
const origin = `http://127.0.0.1:${port}`;
const signOut = process.argv.includes("--sign-out-all");
const reusable = process.argv.includes("--reusable");
const res = await fetch(`${origin}/access/${signOut ? "sign-out-all" : reusable ? "reusable-code" : "code"}`, { method: "POST", headers: { origin } }).catch(() => null);
if (!res?.ok) {
  console.error(res ? `Lati refused (${res.status}). Was it started with LATI_WEB_LAN=1 or LATI_WEB_PUBLIC_ORIGIN?` : `Lati's web server isn't running on port ${port}.`);
  process.exit(1);
}
if (signOut) console.log("Every device is signed out, and every code cancelled.");
else {
  const { code, publicOrigin, lan: onLan } = await res.json();
  const lan = Object.entries(networkInterfaces())
    .filter(([name]) => !/^(lo|docker|br-|veth|tailscale)/.test(name))
    .flatMap(([, list]) => list ?? [])
    .filter((a) => a.family === "IPv4" && !a.internal)
    .map((a) => `http://${a.address}:${port}`);
  console.log(`Open  ${[...(publicOrigin ? [publicOrigin] : []), ...(onLan ? [...lan, `http://${hostname()}.local:${port}`] : [])].join("  or  ")}\nCode  ${code.match(/.{4}/g).join(" ")}   (${reusable ? "works any number of times, for 30 days" : "works once, for 10 minutes"})`);
}

import { execFile, spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import type { DeviceStatus, RpcInput } from "@lati/contracts";
import type { LatiApp } from "./app.ts";
import { RemoteServer } from "./remote.ts";

const cli = ["/Applications/Tailscale.app/Contents/MacOS/Tailscale", "/opt/homebrew/bin/tailscale", "/usr/local/bin/tailscale"].find(existsSync);
const port = 8443;

async function address() {
  if (!cli) throw new Error("Install Tailscale on your Mac and phone, then sign in on both.");
  const run = (args: string[]) => promisify(execFile)(cli, args, { timeout: 5000, maxBuffer: 4_000_000 }).then(({ stdout }) => JSON.parse(stdout));
  const [status, existing] = await Promise.all([run(["status", "--json"]), run(["serve", "status", "--json"])]).catch(() => {
    throw new Error("Open Tailscale and connect this Mac, then try again.");
  });
  const hostname = status.Self?.DNSName?.replace(/\.$/, "");
  if (!hostname || !/^[a-z0-9.-]+\.ts\.net$/i.test(hostname) || status.BackendState !== "Running") throw new Error("Connect this Mac to Tailscale first.");
  if (!status.CertDomains?.includes(hostname)) throw new Error("Enable HTTPS certificates in your Tailscale DNS settings.");
  const rules = [existing, ...Object.values(existing.Foreground ?? {})];
  if (rules.some((rule) => rule.TCP?.[port] || rule.Web?.[hostname + ":" + port] || rule.AllowFunnel?.[hostname + ":" + port])) {
    throw new Error("Tailscale port 8443 is already in use. Lati left that service unchanged.");
  }
  return "https://" + hostname + ":" + port;
}

// Foreground Serve belongs to this process. Never reset or rewrite another app's persistent Serve rules.
export class Devices {
  private server: RemoteServer;
  private tunnel?: ChildProcess;
  private url: string | null = null;
  private error: string | null = null;
  private enabled: boolean;
  private queue = Promise.resolve();
  private shuttingDown = false;
  private retry?: NodeJS.Timeout;

  constructor(private readonly desktop: LatiApp, private readonly webDir: string) {
    this.server = new RemoteServer(desktop, webDir, "");
    desktop.repo.db.exec("CREATE TABLE IF NOT EXISTS device_preferences (enabled INTEGER PRIMARY KEY CHECK (enabled = 1))");
    this.enabled = !!desktop.repo.db.prepare("SELECT enabled FROM device_preferences").get();
  }

  restore() {
    if (this.enabled) void this.control({ action: "start" }).catch(() => {});
  }

  private retryWhenOnline() {
    if (!this.enabled || this.shuttingDown) return;
    clearTimeout(this.retry);
    this.retry = setTimeout(() => this.restore(), 60_000).unref();
  }

  private status(): DeviceStatus {
    return { enabled: this.enabled, url: this.url, error: this.error, invite: this.server.pending, clients: this.server.clients() };
  }

  control(input: RpcInput<"devices.control">) {
    const task = this.queue.then(async () => {
      if (this.shuttingDown) throw new Error("Lati is closing.");
      switch (input.action) {
        case "start":
          clearTimeout(this.retry);
          if (!this.url) {
            this.error = null;
            try {
              await this.start();
              this.desktop.repo.db.exec("INSERT OR IGNORE INTO device_preferences VALUES (1)");
              this.enabled = true;
            } catch (error) {
              await this.stop();
              this.error = error instanceof Error ? error.message : "Could not start phone access.";
              this.retryWhenOnline();
            }
          }
          break;
        case "stop":
          this.desktop.repo.db.exec("DELETE FROM device_preferences");
          this.enabled = false;
          this.error = null;
          await this.stop();
          break;
        case "invite":
          if (!this.url) throw new Error("Turn on device access first.");
          this.server.invite();
          break;
        case "cancel": this.server.cancel(); break;
        case "revoke": await this.server.revoke(input.id); break;
      }
      return this.status();
    });
    this.queue = task.then(() => {}, () => {});
    return task;
  }

  private async start() {
    if (!existsSync(path.join(this.webDir, "index.html"))) throw new Error("Build the web client with pnpm build first.");
    const url = await address();
    this.server = new RemoteServer(this.desktop, this.webDir, url);
    const local = await this.server.listen();
    const child = spawn(cli!, ["serve", "--https=" + port, "http://127.0.0.1:" + local], { stdio: ["ignore", "pipe", "pipe"] });
    this.tunnel = child;
    await new Promise<void>((resolve, reject) => {
      const fail = () => { clearTimeout(timer); reject(new Error("Could not start Tailscale Serve. Check your tailnet permissions and try again.")); };
      const timer = setTimeout(fail, 12_000);
      let output = "";
      const read = (chunk: Buffer) => {
        output = (output + chunk.toString()).slice(-4000);
        if (output.includes(url)) { clearTimeout(timer); resolve(); }
      };
      child.stdout.on("data", read);
      child.stderr.on("data", read);
      child.once("error", fail);
      child.once("exit", () => {
        fail();
        if (this.tunnel === child && this.url && !this.shuttingDown) {
          this.queue = this.queue.then(async () => {
            if (this.tunnel !== child) return;
            await this.stop();
            this.error = "Tailscale stopped. Reconnect it to resume access.";
            this.retryWhenOnline();
          });
        }
      });
    });
    this.url = url;
  }

  private async stop() {
    clearTimeout(this.retry);
    const child = this.tunnel;
    this.tunnel = undefined;
    this.url = null;
    if (child && child.exitCode === null && !child.signalCode) child.kill("SIGINT");
    await this.server.close();
  }

  async close() {
    this.shuttingDown = true;
    await this.queue;
    await this.stop();
  }
}

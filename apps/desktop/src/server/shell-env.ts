import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

/**
 * Apps opened from Finder get a minimal PATH, so `claude` (often in
 * ~/.local/bin or /opt/homebrew/bin) isn't found. Like T3 Code, read PATH
 * from the user's login shell once at startup.
 */
export async function loadShellEnv(base: NodeJS.ProcessEnv): Promise<Record<string, string | undefined>> {
  const env: Record<string, string | undefined> = { ...base };
  if (process.platform !== "darwin") return env;
  const shell = base.SHELL || "/bin/zsh";
  const marker = "__LATI_PATH__";
  try {
    const { stdout } = await execFileAsync(shell, ["-ilc", `printf '${marker}%s${marker}' "$PATH"`], {
      timeout: 5_000,
      env: base,
    });
    const match = stdout.match(new RegExp(`${marker}(.*)${marker}`));
    if (match?.[1]) env.PATH = match[1];
  } catch {
    // keep the inherited PATH
  }
  const extras = [`${base.HOME}/.local/bin`, "/opt/homebrew/bin", "/usr/local/bin"];
  const parts = new Set((env.PATH ?? "").split(":").filter(Boolean));
  for (const p of extras) parts.add(p);
  env.PATH = [...parts].join(":");
  // Lati runs on the user's Claude plan login. Keys, tokens, custom endpoints and
  // cloud-provider switches inherited from the shell would silently bypass it.
  for (const key of [
    "ANTHROPIC_API_KEY",
    "ANTHROPIC_AUTH_TOKEN",
    "ANTHROPIC_BASE_URL",
    "CLAUDE_CODE_USE_BEDROCK",
    "CLAUDE_CODE_USE_VERTEX",
    "CLAUDE_CODE_USE_FOUNDRY",
  ]) {
    delete env[key];
  }
  return env;
}

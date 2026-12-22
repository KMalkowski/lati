import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { Effect, Option } from "effect";

const execFileAsync = promisify(execFile);

/** Keys, tokens, custom endpoints and cloud-provider switches that would silently bypass the user's Claude plan login. */
export const STRIPPED = ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL", "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY"];

/**
 * Apps opened from Finder get a minimal PATH, so `claude` (often in ~/.local/bin or /opt/homebrew/bin) isn't found.
 * Like T3 Code, read PATH from the user's login shell once at startup (at most 5 seconds; otherwise the inherited PATH
 * is kept), add the usual install folders, and strip what would bypass the plan login. Never fails.
 */
export const loadShellEnv = Effect.fn("loadShellEnv")(function* (base: NodeJS.ProcessEnv) {
  const env: Record<string, string | undefined> = { ...base };
  if (process.platform !== "darwin") return env;
  const shell = base.SHELL || "/bin/zsh";
  const marker = "__LATI_PATH__";
  const stdout = yield* Effect.tryPromise((signal) => execFileAsync(shell, ["-ilc", `printf '${marker}%s${marker}' "$PATH"`], { env: base, signal })).pipe(
    Effect.map((r) => r.stdout),
    Effect.timeoutOption("5 seconds"),
    Effect.orElseSucceed(() => Option.none<string>()),
  );
  const match = Option.getOrUndefined(stdout)?.match(new RegExp(`${marker}(.*)${marker}`));
  if (match?.[1]) env.PATH = match[1];
  const parts = new Set((env.PATH ?? "").split(":").filter(Boolean));
  for (const p of [`${base.HOME}/.local/bin`, "/opt/homebrew/bin", "/usr/local/bin"]) parts.add(p);
  env.PATH = [...parts].join(":");
  for (const key of STRIPPED) delete env[key];
  return env;
});

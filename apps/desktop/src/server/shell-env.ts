import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { Effect, Option } from "effect";

const execFileAsync = promisify(execFile);

/** These would silently bypass the user's Claude plan login. */
const STRIPPED = ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL", "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY"];

/** Apps opened from Finder get a minimal PATH, so `claude` isn't found: read it from the login shell. */
export const loadShellEnv = Effect.fn("loadShellEnv")(function* (base: NodeJS.ProcessEnv) {
  const env: Record<string, string | undefined> = { ...base };
  for (const key of STRIPPED) delete env[key];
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
  return env;
});

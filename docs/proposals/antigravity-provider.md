# Antigravity as a second tutor provider, the way T3 Code runs it

Status: **built (2026-12-08)** from revision 4, without the spike: the owner asked to test it live. Council on rev 4: round 1 Opus 6.5 / Gemini 5.5, round 2 8 / 7.5, round 3 8.5 / 8.5; GPT 6.2 Sol 429 in all three rounds.

What the build changed from this text, after a probe of agy 1.5.14 (mac14) and a real 1.5.17 run on the dev Mac:
- **No vendored effect-acp.** A ~250-line JSON-RPC client (`acp/rpc.ts`) reads stdout in one place, so notifications and requests come out in order by construction (the two-queue problem in §3.2 doesn't arise). It speaks ACP v1, which agy answers with.
- **Tools reach agy through the stdio bridge** (agy's v1 `initialize` advertises no `mcpCapabilities`). The bridge is an inline `-e` script run with `ELECTRON_RUN_AS_NODE`; the endpoint speaks plain JSON-RPC over POST, without the MCP SDK.
- **The barrier hangs on both** the call's own `tool_call` update and its permission request (grants are per call id); a call with no go-ahead after 5 s runs anyway.
- **Version floor 1.5.8**, and T3 Code's managed copy (`~/.t3/tools/antigravity-acp/…/antigravity`) is found after `LATI_AGY_PATH` and `agy` on PATH.
- **agy 1.5.17 ignores `SSH_CONNECTION`** and signs in through the Keychain entry every profile shares (its log: "authenticated via keyring"). So Lati uses the Mac's Antigravity login when there is one, and **never sends ACP `logout`**; there's no Sign out button. 1.5.14 still honours `SSH_CONNECTION` and uses the pasted-code sign-in.
- **The system-prompt question (§4.6)** is settled conservatively: a session resumes only with the prompt hash it was opened with (kept in `state.json`), otherwise it's `sessionLost` and the engine recaps. No database column.
- **Tools, checked on real agy 1.5.17** (its hook input names them):
  - `read_file` arrives as `fs/read_text_file`, and Lati refuses it.
  - `write_file`, `edit_file` and `run_command` ask permission, and Lati refuses them.
  - `search_web` runs **without asking**. Its updates have kind `search` and the title `"<query>" on Web`.
  - There's no directory listing, text search or page reading, so the ship gate passes.
  - For turns without the web (Ask), Lati turns search off with agy's supported `PreToolUse` hook: `{"decision":"deny"}`, matcher `search_web`, in `<cwd>/.agents/hooks.json` for that turn only. Verified with and without the hook.

Rev 4 changes:
- **Permission requests travel inside the prompt stream's own queue,** in order with the text, so the barrier can't overtake text still queued. This matches T3 Code's `drainEvents`, which puts its `EventStreamBarrier` on the same `eventQueue` under the notification semaphore. effect-acp handles notifications in the reader but sends requests through a separate `serverQueue`.
- **Permissions:**
  - allow once only, never `allow_always`;
  - `interaction_*` requests are refused before any title check;
  - the command-field check covers every allow row.
- **Sign-in and turns exclude each other, both ways,** and sign-in operations don't overlap.
- **`TurnInput.ephemeral`** for Ask and the sign-in check (temp folder, cleanup). The database guard on cleanup is cut.
- **No resume capability with a stored session** means `sessionLost` and a recap.
- **`INVALID_THINKING_SIGNATURE`** means `sessionLost`.
- **A below-floor agy** says "update", not "install".
- **The session-prompt record** is a hash of the full system prompt, so edited prompts are caught.
- **Barriers are acknowledged even while stopping.**
- **Quitting mid-Ask** is covered.
- **Cut:** spike item 1's with-and-without A/B on the Antigravity line.

Rev 2 folded in council round 1 (Opus 6.5, Gemini 5.5; GPT returned 429):
- **Sign-in** uses agy's pasted-code `--login` flow, and sets `SSH_CONNECTION` so the login stays in Lati's own profile.
- **File reads** are routed to Lati and refused.
- **Tool permissions** use T3 Code's exact guards.
- **Text ordering.** Lesson text is delivered before any tool runs.
- **Error text.** A provider error's text is never saved as the tutor's words.
- **Outcome check** reads only the last step after a baseline.
- **Engine fixes:** model wiring, provider switching and the quit budget.
- **Cuts:** effort settings, the separate Refresh models button, Claude-only error mapping, and possibly the stdio bridge.

Rev 3 folded in round 2 (Opus 8, Gemini 7.5; GPT returned 429):
- **The text barrier moves onto the permission request.** That request arrives on stdout in order with the text. The barrier is an acknowledged event, like T3 Code's `EventStreamBarrier`. Calls run only on a one-use grant.
- **The session is set to `default` mode** explicitly before each prompt.
- **Ported from T3 Code as they are:** the sign-in-required predicate (including the no-browser `-32603`), the stdout transform, and the outcome message extraction with its fixed fallback.
- **`sessionLost`** is set only for an unknown session.
- **Busy guard.** Sign-in, sign-out and provider switches are refused while anything runs or is queued.
- **Reads.** Unasked reads outside the folder that can't be excluded block shipping.
- **One Antigravity line in the tutor prompt**, because `_meta` adds to agy's own prompt instead of replacing it.
- **Cuts:** the custom kill sequence, protobuf metadata parsing, the binary-path field, and `antigravity` on `PATH`. The Antigravity code is six files instead of nine.

## 1. Why, and what's allowed

Lati's tutor runs only on Claude Code today. Many learners have a Google AI plan instead. T3 Code ships Antigravity as a built-in provider by driving Google's own `agy` binary over the Agent Client Protocol (ACP). This proposal does the same in Lati, with the same layering, so the tutor can run on the learner's Gemini allowance.

We treat Lati as a single-user development tool of sorts: one person, on their own machine, with their own Google sign-in. The Antigravity Additional Terms, Section 6 (rewritten around 2026-12-01), are the binding text.

**Allowed by Section 6:**
- running the **unmodified** harness through its supported interfaces;
- "wrapping it with a third-party user interface (e.g., via agent client protocol)";
- "calling it as a tool or subagent from another harness";
- headless use;
- MCP servers, skills, rules and hooks as extension points.

Section 6 asks neither for single-user nor for interactive use. The "subagent from another harness" clause is what covers the prompts Lati sends without a click: follow-ups for missing tools, and reruns with a recap. The Google forum staff reply about T3 Code (2026-10-26) adds the narrower "single-user, interactive development" framing, which Lati also meets.

**Forbidden by Section 6, and how this design stays clear of each:**

| Forbidden | How this design avoids it |
| --- | --- |
| Using Antigravity credentials (OAuth tokens) or entitlements outside the official runtime | Lati never reads, copies, stats or forwards agy's credential files. Sign-in is agy's own `--login`: Lati shows Google's link and passes the code the learner pastes to agy's stdin. agy does the exchange and stores the result. |
| Modifying or bypassing the runtime, or using it as "a raw model proxy for an external agent loop or inference backend" | Every Lati turn is one ACP `session/prompt` that agy runs end to end, with its own model calls and its own tool loop. Lati supplies tools through MCP, which is a supported extension. The Ask chat (no tools, one reply) is still agy's loop, the same shape as T3 Code's `AntigravityTextGeneration`. |
| Sharing, pooling or reselling entitlements across users | One sign-in per Lati install. There is no proxy mode, no account rotation and no multi-account support for Antigravity. |

**Deliberate choices to note:**
- **`SSH_CONNECTION`** (§4.2) is an environment variable that changes where agy stores its login. It doesn't modify agy, and T3 Code ships the same setting.
- **A tool exclusion in the profile**, if §4.5 needs one, is agy's own supported configuration, not a modification.
- **Gemini models only.** ACP clients get only "the Gemini models included in your plan".
- **No quota readout.** T3 Code was asked on 2026-11-25 to remove its Antigravity usage-limit display. Lati reads no quota (§9). A reset time inside an error message is the error's own text, and is shown as it is.

## 2. T3 Code's architecture, and how Lati mirrors it

T3 Code splits its Antigravity integration into four layers. The source is MIT-licensed; paths below are in `pingdotgg/t3code`.

| T3 Code layer | What it does | Lati counterpart |
| --- | --- | --- |
| `packages/effect-acp` | Protocol-only ACP client on Effect 4: newline-delimited JSON-RPC over a child process's stdio, generated v1/v2 schemas, `AcpClient` service with `agent.*` calls and `handle*` registrars, and `transformStdout` (a byte-stream transform) / `transformSessionUpdate` hooks. It spawns nothing. | **`packages/effect-acp`, vendored** (§3.1). |
| `packages/provider-acp` (`AcpSessionRuntime`, `runtimeModel`, `clientPolicy`, `stderr`) | Generic ACP runtime: spawn; `initialize` → `authenticate` → `session/new`/`session/resume`; `setMode`; prompt serialisation; waiting until a prompt is queued before cancelling; `session/update` parsing; the `EventStreamBarrier` event (a `Deferred` the consumer acknowledges); a bounded stderr tail. | **`packages/providers/src/acp/`**: a slim `AcpSession` with only what one Lati turn needs (§3.2). It contains no Antigravity names. |
| `apps/server/src/provider/acp/Antigravity*`, `AntigravityAcpSupport.ts`, `antigravityAuthSupport.ts`, `AntigravityInstallation.ts`, `AntigravityTurnOutcome.ts`, `AntigravitySessionFiles.ts` | The Antigravity "flavor": binary resolution and version gates, the private `GEMINI_HOME` profile, the environment, eager `authenticate`, the system-prompt `_meta` extension, model config, permission guards, turn outcome from agy's session log, and session-file cleanup. | **`packages/providers/src/antigravity/`** (§4). |
| `Drivers/AntigravityDriver.ts` (`codeLogin`, `probe`), `ProviderAdapterV2` | Composition root: provider instance, passive status probe, `--login` sign-in, adapter, text generation. | **`AntigravityProvider`** implements Lati's `Provider` service. **`AntigravityAuth`** is a separate service for sign-in and sign-out, so `Provider` stays turn-shaped. A small **`Providers`** registry routes by the chosen provider (§5). |

**Deliberately not copied.** These belong to T3 Code's multi-thread coding workbench:
- steering, rollback, fork and compaction;
- subagent transcripts;
- file-edit diffs and client terminals;
- multi-account instances;
- the managed runtime download;
- usage limits;
- other sign-in methods.

Lati's `Provider` interface stays turn-shaped (`runTurn` → `Stream<ProviderEvent, ProviderFailure>`), as its doc comment already anticipates.

## 3. The generic layers

### 3.1 `packages/effect-acp` (vendored)

- **What's copied.** `src/` (client, protocol, rpc, compat, schema, errors, `_generated/`), `package.json` and `LICENSE`, from a recorded T3 Code commit. The generator script isn't copied: an update means re-copying.
- **Licensing.** Each file keeps T3 Code's MIT notice.
- **Size.** About 25k lines, about 20.6k of them generated v1/v2 schemas. It sits outside Lati's lint scope and is never hand-edited; fixes go upstream as a PR to T3 Code. It's typechecked as a workspace dependency.
- **Dependencies.** It depends only on `effect`. Spawning needs `@effect/platform-node@4.2.0`, pinned like `effect`, in `packages/providers`.

The alternatives were writing our own client (protocol, framing and schemas to maintain ourselves), or the promise-based TypeScript ACP SDK (which would need wrapping for interruption). Vendoring matches T3 Code and is Effect-native.

### 3.2 `packages/providers/src/acp/session.ts`

`AcpSession` is a scoped Effect resource for one agent process. It follows the ACP spec, and anything vendor-specific comes in through hooks, as in T3 Code's generic layer:

```ts
interface AcpSpawn { command: string; args: string[]; cwd: string; env: Record<string, string> } // complete env (extendEnv: false)
interface AcpSessionOptions {
  spawn: AcpSpawn;
  clientInfo: { name: "lati"; title: "Lati"; version: string };
  clientCapabilities: { fs: { readTextFile: boolean; writeTextFile: false }; terminal: false };
  authMethodId: string;                         // sent eagerly, before session/new
  mcpServers: AcpMcpServer[];                    // ACP shape: env and headers are { name, value }[]
  sessionMeta?: (init: InitializeResult) => Record<string, unknown> | undefined;
  checkAgent?: (init: InitializeResult) => Effect<void, AcpStartFailure>;  // right after initialize (§4.1)
  resume: string | null;                         // session/resume when advertised, else session/new
  transformStdout?: (bytes: Stream<Uint8Array>) => Stream<Uint8Array, AcpTransportError>;  // effect-acp's hook, passed through
  onStderr?: (chunk: string) => void;
  onReadTextFile: (req: ReadTextFileRequest) => Effect<never, AcpRequestError>;  // §4.5: always refused
  // No permission callback: permission requests arrive in the prompt stream (below).
}
// AcpSession.make(options): Effect<AcpSession, AcpStartFailure, Scope | ChildProcessSpawner>
interface AcpSession {
  readonly sessionId: string;
  readonly agentInfo: { name: string; version: string };
  currentMode(): string | null;
  configOptions(): ConfigOption[];  // the latest: session result, set_config_option replies, config_option_update
  setConfigOption(id: string, value: string): Effect<ConfigOption[], AcpRequestError>;
  setMode(modeId: string): Effect<void, AcpRequestError>;  // a `mode` config option if offered, else session/set_mode
  prompt(blocks: ContentBlock[]): Stream<AcpTurnEvent, AcpTurnFailure>;  // ends on stopReason
}
// AcpTurnEvent includes { type: "permission"; request: PermissionRequest; reply: Deferred<PermissionOutcome> }.
// A permission request with no prompt running is answered { outcome: "cancelled" }.
```

**Startup.**
- `initialize` waits up to 90 seconds, as in T3 Code.
- `terminal` is off.
- `fs.writeTextFile` is off: T3 Code notes that advertising it makes agy switch from diff edits to whole-file writes.
- `fs.readTextFile` is on, so reads reach Lati (§4.5).

**Requests Lati doesn't serve.** Any other agent→client request (terminal, write, elicitation, extension methods) gets JSON-RPC "method not found". It never hangs.

**Ordering.** effect-acp handles `session/update` notifications in its reader, but sends agent→client requests through a separate `serverQueue`. So arriving in order on stdout isn't enough by itself. `AcpSession` puts both into **one** queue, the prompt stream's: the update handler and the `session/request_permission` handler offer to it under one semaphore. That's how T3 Code's `drainEvents` keeps its `EventStreamBarrier` in order with the updates. A `permission` event therefore comes out of `prompt()` after every update agy wrote before it. §4.4 depends on this.

**Stopping, within the quit budget.** On quit, `engine.shutdown()` waits up to 2 s for turn fibers. Then `will-quit` disposes the runtime and the app exits (`main.ts:238-262`). Turn fibers run outside the managed runtime, so nothing waits for them after that. The scope's finalizer therefore has 1.5 s:
1. If the prompt has been dispatched (T3 Code's `awaitPromptQueued`: agents drop a cancel that arrives before its prompt), send `session/cancel` and wait up to 500 ms for `cancelled`.
2. Then the spawner's own `kill({ forceKillAfter: "500 millis" })`, which signals the process group, as T3 Code's `retireRuntime` does. The spawn also gets `forceKillAfter: "500 millis"`.

There's no 3-second graceful wait: T3 Code needs that because it keeps one agy per thread. Lati drops the process anyway, and the session id is discarded on Stop.

**Errors.** stderr is kept as a bounded, redacted tail, a small port of T3 Code's `stderr.ts`, and appended to start and transport failures.

**Event parsing.** `session/update` is parsed into `AcpTurnEvent`, following T3 Code's `runtimeModel.parseSessionUpdateEvent`:

| `session/update` | `AcpTurnEvent` |
| --- | --- |
| `agent_message_chunk` (text) | `text-delta` |
| `agent_thought_chunk` | `thought` |
| `tool_call`, `tool_call_update` | `tool` with id, title, kind, status, rawInput |
| `config_option_update`, `current_mode_update` | updates `configOptions()` / `currentMode()`, then `other` |
| (request) `session/request_permission` | `permission` with a `reply` Deferred |
| everything else | `other` (a heartbeat) |

**Resume.** If `resume` is set but the agent doesn't advertise `sessionCapabilities.resume`, `make` fails with `sessionLost`. It never falls back to a blank `session/new`: the engine sends a resumed session the prompt without a recap (`engine.ts:1842`), so a silent fallback would lose the chat's context.

**One process per turn.** Each `runTurn` opens its own `AcpSession`, and continuity comes from `session/resume`. This is what Lati does with Claude Code, and it keeps Stop simple: interrupting the turn closes the scope. If the spike (§10) shows startup costs more than about 3 seconds, a later revision keeps one `AcpSession` per chat between jobs, behind the same interface.

## 4. The Antigravity flavor: `packages/providers/src/antigravity/`

| File | Covers |
| --- | --- |
| `installation.ts` | §4.1 |
| `profile.ts` | §4.2, plus T3 Code's sign-in-required predicate and stdout transform, and session-file cleanup |
| `auth.ts` | §4.3 |
| `policy.ts` | §4.5, §4.6 |
| `provider.ts` | §4.4, §4.7 |
| `outcome.ts` | §6 |

### 4.1 Finding agy (`installation.ts`)

This follows T3 Code's `AntigravityInstallation.resolve`, minus the managed runtime:

1. **`LATI_AGY_PATH`** from the environment, if set, for development and unusual installs. There's no Settings field in v1.
2. **`agy` on the login-shell `PATH`.** Only `agy`, as in T3 Code's `resolvePath`: `antigravity` on `PATH` may be the IDE's launcher.
   - Each candidate is checked with `--version` and `acp --help` (with `AGY_CLI_DISABLE_AUTO_UPDATE=true`), cached by path and mtime.
   - It is compatible when `acp --help` works and the version is at least **1.5.22**. That's higher than T3 Code's 1.5.1 floor, for two reasons: before 1.5.8, MCP permission titles don't name the server, so §4.5's guards can't be trusted; and 1.5.22 is the version the fixtures are recorded from.
   - A version string that doesn't parse is accepted, as in T3 Code's `antigravityServesT3Code`. The handshake check below still applies.
3. **An `agy` below the floor**, when no compatible one is found, is kept as the result, as T3 Code's `resolvePath` keeps an incompatible fallback. `detect` reports it as installed, with its version and path and "Update Antigravity (agy update) to 1.5.22 or later." `runTurn` fails with that `validation_error`.
4. **Otherwise not installed.** The status message is "Install the Antigravity CLI from antigravity.google, then come back to sign in", with a link.

**Handshake check.** `checkAgent` runs right after `initialize`, before `authenticate`, and checks `agentInfo.version` against the same floor, as T3 Code's `checksVersionAtHandshake` does. Failing it is a `validation_error`: "Update Antigravity (agy update) to 1.5.22 or later."

**No managed download.** The learner installs agy with Google's installer. That keeps Lati out of the question of whether apps may fetch the binary, and avoids about 1.25 GiB plus an updater.

### 4.2 A private profile and a clean environment (`profile.ts`)

**The profile.**
- It lives at `<dataDir>/providers/antigravity/profile/`, mode 0700, and Lati owns it.
- Before a spawn, Lati makes sure `antigravity-acp/settings.json` holds `{ "auth": { "type": "oauth-personal" } }`, never a credential. It's written only when it differs, through a temp file and rename, since other chats' agy processes may be reading it.
- **Unlike T3 Code, Lati links none of the user's `~/.gemini` setup into the profile:** no skills, `AGENTS.md`, `GEMINI.md`, `mcp_config.json` or hooks. This is the equivalent of `settingSources: []` and `strictMcpConfig: true` in `claude.ts`.

**The command**, as in T3 Code's `buildAntigravityAcpSpawnInput`:

```
<agy> acp --gemini-dir <profile> --app-data-dir antigravity-acp
```

The working folder for tutor turns is the chat's folder; for Ask and checks it's a temp folder (§5.2).

**The environment** is the complete child environment (`extendEnv: false`), built from the login-shell env.

*Removed*, matching names case-insensitively, as in T3 Code's `antigravityEnvironment`:
- **Google credentials and projects:** `GEMINI_API_KEY`, `GOOGLE_API_KEY`, `GOOGLE_APPLICATION_CREDENTIALS`, `GOOGLE_CLOUD_PROJECT`, `GOOGLE_CLOUD_LOCATION`, `GOOGLE_CLOUD_QUOTA_PROJECT`, `GOOGLE_GENAI_USE_VERTEXAI`, `GCLOUD_PROJECT`, `CLOUDSDK_CORE_PROJECT`.
- **agy's own switches:** `AGY_ACP_CCPA_PROJECT`, `AGY_ACP_ENABLE_OAUTH`, `GEMINI_HOME`, `AGY_ACP_FORCE_FILE_STORAGE`, `AGY_CLI_DISABLE_AUTO_UPDATE`.
- **Process plumbing:** `BROWSER`, `PYTHONUNBUFFERED`, `ELECTRON_RUN_AS_NODE`, `CHROME_CRASHPAD_PIPE_NAME`, `DISPLAY`, `WAYLAND_DISPLAY`.
- **Every `ANTHROPIC_*` variable.**

*Set:*
- `GEMINI_HOME=<profile>`.
- `SSH_CONNECTION=127.0.0.1 0 127.0.0.1 0`, unless the shell has a real one. agy 1.5 ignores `AGY_ACP_FORCE_FILE_STORAGE` and keeps Google sign-ins in **one OS Keychain entry shared by every profile**, unless it believes it runs over SSH (T3 Code, `antigravityAuthSupport.ts:226`). Without this:
  - Lati would share the learner's IDE login;
  - Sign out would sign them out everywhere;
  - a signed-out turn could open a browser by itself.
- `AGY_ACP_FORCE_FILE_STORAGE=1`, as T3 Code sets it.
- `AGY_CLI_DISABLE_AUTO_UPDATE=true`: a turn must not update the binary under itself.
- `BROWSER=/usr/bin/true`, on every spawn, so agy can never open a browser by itself. Sign-in links are opened by Lati (§4.3).
- `PYTHONUNBUFFERED=1`.

A stray API key in the shell therefore can't quietly turn a plan login into per-token billing.

### 4.3 Signing in (`auth.ts`, the `AntigravityAuth` service)

This is T3 Code's `codeLogin` for `oauth-personal`:

1. In Settings → Antigravity, **Sign in** runs `<agy> acp --gemini-dir <profile> --app-data-dir antigravity-acp --login` as a scoped process, with the environment from §4.2, in a temp folder.
2. Lati takes the first stdout line starting with `https://accounts.google.com/` and validates it as T3 Code's `parseAntigravityAuthorizationUrl(url, "code")` does:
   - path `/o/oauth2/auth`;
   - exactly one `state`, `redirect_uri` and `response_type=code`;
   - `redirect_uri` equal to `https://antigravity.google/oauth-callback`;
   - no credentials or hash in the URL;
   - at most 16,384 characters (T3 Code's limit), with no whitespace.
3. Lati opens the link with a new `AppHost.openExternal(url)` (Electron `shell.openExternal`, https only). The card switches to "Paste the code from the Antigravity page", with a code field and Cancel.
4. The pasted text is checked as T3 Code's `antigravityLoginResponse` does: a single-line code, or that page's URL carrying this sign-in's `state`. It is then written to agy's stdin with a newline. Lati never sends it anywhere else and never stores it.
5. `--login` exits 0. Lati then checks the result with a throwaway ACP session in a temp folder (`initialize`, `authenticate`, `session/new`, close, cleanup per §5.2). It records the `model` config option's values and "signed in, checked at <time>" in `state.json` (§5.1).

**Timeouts and cancelling.**
- No link within 60 s: "agy didn't start the sign-in. Run `agy` in a terminal to check it works."
- Cancel, or 10 minutes with no code, kills the process.

**Quitting mid-sign-in.** The `--login` and check processes are scoped to the `Lati` layer's runtime, with the same 1.5 s kill budget, so quitting never waits on them.

**Failures** follow T3 Code's `safeAuthFailure`:

| What agy reports | What Lati shows |
| --- | --- |
| `SUBSCRIPTION_REQUIRED` | "Google needs an eligible Antigravity plan for this account." |
| Access denied or cancelled | "Sign-in was cancelled." |
| `-32603` on `session/new` after sign-in | "Signed in, but Antigravity couldn't load models. Try again later." |

**Sign out** sends ACP `logout` when the agent advertises `auth.logout`. Otherwise, and in any case afterwards, Lati deletes its own profile folder. The learner's own `~/.gemini` is never touched.

**Never mid-turn, in both directions.** The profile holds the live session databases, and T3 Code stops its sessions before logout for the same reason.
- Sign in, Check sign-in and Sign out are refused while anything runs or is queued (§5.1's `anyBusy`), with "Wait for the tutor to finish, or stop it, then try again."
- `AntigravityAuth` holds one state, `idle | signIn | check | signOut`, as T3 Code's `withProcess` does. A second sign-in action while one is in progress is refused.
- `AntigravityProvider.runTurn`, and a `settings.save` that switches provider, are refused while that state isn't `idle`: "Finish or cancel the Antigravity sign-in first." Queued jobs stay queued.
- `settings.save` makes both checks right before its synchronous transaction, after the `await` for secrets, so nothing slips in between.
- `LatiApp.close()` cancels any sign-in in progress first. Sign out also clears every chat's `provider_session_id` and `provider_session_prompt` in one transaction, so the next turn starts with a recap instead of a failed resume.

### 4.4 The tutor's tools over MCP (`provider.ts`, `mcp-endpoint.ts`, maybe `mcp-bridge.ts`)

For a turn with tools, the Antigravity provider serves the turn's `TurnTool`s on a loopback Streamable-HTTP MCP endpoint. The endpoint lives inside the provider, as `claude.ts` keeps its MCP server, so the engine stays transport-agnostic. It uses `@modelcontextprotocol/sdk`, already in the tree through the Agent SDK and pinned directly. The endpoint is a scoped resource of the turn:
- It binds `127.0.0.1:0` and accepts only `Authorization: Bearer <random per-turn token>`. The token is compared as SHA-256 digests with `crypto.timingSafeEqual`, so the lengths are always equal and it never throws.
- It rejects any request with an `Origin` header, or with a `Host` other than exactly `127.0.0.1:<bound port>`, and caps the body at 2 MiB.
- When the turn's scope closes, it destroys open sockets and stops listening.
- The zod shapes and handlers are the ones `claude.ts` hands to `createSdkMcpServer`, unchanged.
- A turn with no tools (Ask, chats without tools) starts no endpoint and passes `mcpServers: []`.

**How agy reaches it.** The spike decides:
- **First choice: HTTP directly.** `{ type: "http", name: "lati", url, headers: [{ name: "Authorization", value: "Bearer …" }] }`. **This differs from what T3 Code does for its own tools.** agy 1.5.22 advertises no `mcpCapabilities`, so T3 Code reaches its own server through its stdio bridge; `acceptsUnadvertisedHttpMcp` only keeps users' HTTP servers in the list. agy does take those HTTP servers, so direct HTTP is worth trying. If it works, there's no bridge. In this mode the token sits in `session/new`'s parameters, and agy may write it to the profile's conversation database. That's acceptable: the token is per turn, and the endpoint is gone when the turn ends.
- **Fallback: T3 Code's stdio bridge, as T3 Code does it.** `{ name: "lati", command: process.execPath, args: [<bridge.js>], env: [{ name: "LATI_MCP_URL", value }, { name: "LATI_MCP_TOKEN", value }, { name: "ELECTRON_RUN_AS_NODE", value: "1" }] }`. It's about 60 lines: stdio JSON-RPC in, HTTP out. The token lives only in the bridge's env, never in agy's.

**Frozen toolbox.** agy freezes its toolbox per turn. Lati's tools are fixed per turn already, so all are listed up front and no proxy tool is needed.

**Text before tools (delivery barrier).** With Claude, the assistant message, with its text first, reaches the engine before the tool runs. With agy, the tool call reaches the endpoint over a separate socket, while lesson text agy wrote before it may still sit unread in the stdout pipe. If `ask` ran first, `ctx.askedCard` would make the engine drop that text (`engine.ts:1918`), and `predict`/`check` would fail on `textSinceGrade === 0`. Draining Lati's own queue isn't enough, because the gap is in the unread pipe. So the barrier hangs on stdout, where order holds:

1. In `default` mode, agy asks permission before an MCP call. That's why T3 Code has MCP guards outside Auto mode; spike item 3 confirms it.
2. The permission request comes out of the prompt stream as a `permission` event, after every update agy wrote before it (§3.2, Ordering). The provider's mapper owns the gathered text, and it handles the event in order:
   - it decides with `policy.ts`;
   - for a `lati` tool, it closes the gathered text into a `text` event, then emits `{ type: "barrier", ack: Deferred<void> }`, a new `ProviderEvent` like T3 Code's `EventStreamBarrier`.
3. A fiber forked into the turn's scope waits for `ack`, then records the grant and completes `reply` with allow once. The mapper itself never waits, so the stream can't deadlock on its own consumer.
   - The engine completes `ack` when it reaches the barrier, which proves every earlier event was handled. It acknowledges barriers **before** its `isStopping` filter (`engine.ts:1836`), so a barrier never waits on a stopping turn.
   - The wait races the turn's closing. On Stop, a watchdog or quit, `reply` is `cancelled`. That finalizer is registered after `AcpSession.make`, so it runs before the session's cancel wait.
4. Each allow adds a one-use grant for that tool name, as a per-tool counter, so two parallel calls to the same tool both work. The endpoint runs a call only by consuming a grant. A call with no grant is refused with a tool error ("Lati didn't approve this call"). The handler never waits on the engine itself.
5. If spike item 3 shows agy doesn't ask before MCP calls, steps 2–3 move into the handler. It waits (up to 5 s) for agy's matching `tool_call` update to come out of the stream, has the mapper run the barrier, then runs the tool.

### 4.5 Permissions and reads: the tutor can't touch the machine

agy has built-in tools for commands, edits, file reads and search, and the web. Claude Code's equivalents are disallowed in `claude.ts`.

**Mode.** Before every prompt, the session is set to `default` (approval-required) unless it already reports it (§4.7 step 4). T3 Code calls `setMode("default")` the same way, and its `antigravitySessionMode` maps to `default`. Every non-read action then reaches Lati as `session/request_permission`.

**Permission answers** (`policy.ts`, with T3 Code's `isAntigravityT3McpRequest` guards; Lati never answers "ask"). Checked in this order:

1. `request.toolCall.toolCallId` starting with `interaction_` (agy's own question to the user; its title is model-written text) → `{ outcome: "cancelled" }`, before any title check.
2. Any request whose `rawInput` has a command field (`CommandLine`, `command_line`, `commandLine` or `command`, per T3 Code's `AntigravityProtocol`) → reject. This applies before every allow row.
3. The table:

| Request | Answer |
| --- | --- |
| Title matches `^Run mcp_lati_(?<tool>[A-Za-z0-9_]+)\??$`, `rawInput.CommandLine` is not a string, and `tool` is one of **this turn's** tool names | barrier (§4.4), then allow once and record a grant |
| Title matches `^MCP Tool (?<tool>[A-Za-z0-9_]+)\??$`, `rawInput.ServerName === "lati"`, `rawInput.ToolName === tool`, and `tool` is one of this turn's tool names | barrier, then allow once and record a grant |
| agy's web search or URL-reading tool, matched by **exact tool title** from the fixtures (never by ACP `kind`: `search` covers local file search), `rawInput.CommandLine` not a string, and the turn isn't `noWeb` | allow once |
| anything else: commands, edits, deletes, moves, file search, browser, subagents | the request's `reject_once` option, or `{ outcome: "cancelled" }` when it has none |

"Allow once" is `allow_once` only. **Never `allow_always`**: T3 Code notes it "can persist beyond the session". Here it would stop later requests, skipping the barrier and the grants, and could carry web access into a `noWeb` turn. A request with no `allow_once` option is refused. Spike item 3 checks that `allow_once` is offered for MCP and web calls. A rejection goes back to the model as a refusal.

**Reads.**
- **Client reads.** Lati advertises `fs.readTextFile: true`, as T3 Code's `clientFileReads` does, so agy sends file reads (`client_view_file`) to Lati. Lati refuses every `fs/read_text_file` with invalid-params: "File reading is off for the tutor."
- **agy's own read tools.** `list_dir`, grep and find may still read without asking. Claude's setup disallows Read, Glob and Grep outright, and Lati shouldn't offer less. Spike item 3 is a **ship gate**:
  - If they stay inside `cwd` (an empty folder), nothing more is needed.
  - Otherwise, check whether a supported profile setting excludes them, such as a rule or a tool allow or deny list in agy's settings. That's configuration, not modification. If one does, the profile carries it.
  - If reads outside `cwd` can be neither excluded nor contained, Antigravity doesn't ship, as for unasked shell commands. Turning off web alone isn't enough: whatever is read still goes into the prompt sent to Google.

### 4.6 The tutor's instructions (`policy.ts`)

ACP has no system-prompt field. T3 Code uses agy's extension: `_meta: { antigravity: { systemPrompt: { append } } }` on `session/new`, sent only when `initialize` advertises `agentCapabilities._meta.antigravity.systemPrompt.append === true`.

Lati's system prompt changes between jobs in a chat: `core` plus `draft`, `measure`, `teach` or `practice`. The spike checks whether `session/resume` applies a changed `_meta`, and whether it **replaces** the earlier one or adds to it.

- **Resume replaces it:** the whole `systemPrompt` goes in `_meta` on `session/new` and `session/resume`.
- **Only `session/new` honours it:** the chat stores a SHA-256 hash of the full system prompt its session was opened with, in a new `chats.provider_session_prompt` column that is cleared with `provider_session_id`. A hash rather than prompt ids, so a prompt the learner edited also counts as changed. A job whose prompt hash differs starts a fresh session with a recap, through the existing lost-session path. Stage changes happen a few times per goal, so this costs a few recaps. This applies to Antigravity only: Claude gets the system prompt on every turn.
- **Not advertised at all:** Antigravity isn't offered (status: "This agy version can't take Lati's tutor instructions; update agy"). A system prompt pasted into every user turn would be weaker and noisier.

**It appends.** `systemPrompt.append` keeps agy's own coding-agent prompt, which describes its file, shell and browser tools, in front of the tutor's. Claude's `systemPrompt` replaces the default. So the appended prompt starts with one Antigravity-only line, added by `policy.ts` and not part of the editable prompts:

> You are working as Lati's tutor. Use only the lati tools, and web search or page reading when they're offered. Don't use file, shell, browser or other built-in tools: they're turned off and will be refused.

The line ships as is. Spike item 1 counts refused native-tool attempts per turn, and only frequent refusals would call for more.

Lati never writes `GEMINI.md` or `AGENTS.md` into the chat folder.

### 4.7 One turn (`provider.ts`, `runTurn`)

1. Resolve agy (§4.1). If it's missing, fail with `permission_error` and the install message. If `AntigravityAuth` isn't idle, fail with `permission_error`: "Finish or cancel the Antigravity sign-in first."
2. If `input.shouldStart()` is false, interrupt before anything is opened.
3. Open the MCP endpoint if the turn has tools (§4.4), then the `AcpSession`, with `resume: input.resumeSessionId` (always `null` when `input.ephemeral`, §5.2). `checkAgent` runs right after `initialize` (§4.1). Emit `{ type: "session", sessionId }`, except for ephemeral turns.
   - **Signed out.** T3 Code's `isAntigravitySignInRequiredError`, ported as it is, catches three cases:
     - ACP `-32000`;
     - `-32603` with a message starting "No browser is available here". agy 1.5 answers this way when it can't open a browser; under `SSH_CONNECTION` that's the expected case, and fixture 8 settles exactly when;
     - agy's sign-in line on stdout, with the prefix `Open the following link to authenticate the ACP server: `. The turn-time stdout transform, a trimmed port of T3 Code's `makeAntigravityStdoutTransform`, fails at once on that prefix with T3 Code's sign-in-required transport error, instead of waiting out the 90 s timeout. It doesn't parse the URL: turns never sign in, and URL checks live only in `auth.ts`.

     All three become `permission_error`: "Antigravity isn't signed in. Open Settings → Antigravity and sign in." Lati records `authenticated: false` and emits a providers update.
   - **Unknown session.** Only the `session/resume` error shape recorded in fixture 6 becomes `ProviderFailure { sessionLost: true }`. The engine reruns with a recap, as for Claude. Any other resume failure (a transient `-32603`, a crash, a timeout) is a `transport_error`, and the chat keeps its session.
4. `setMode("default")`, unless `currentMode()` already reports `default`. This is what makes §4.5's permission requests happen.
5. If `input.model` is set: if it's among the `model` config option's values, set it. Otherwise fail with `validation_error`: "That Gemini model isn't offered to your plan any more. Pick another in Settings." This matches T3 Code, which fails on an explicit unlisted model. `null` sends nothing (agy's default). Thinking level isn't set in v1 (§5.2).
6. Check `input.shouldStart()` again, then record the outcome baseline (§6).
7. Send `session/prompt` with one text block, and map the events:

| From the ACP stream | Lati `ProviderEvent` |
| --- | --- |
| `text-delta` | `text-delta`, and the text is gathered |
| a permission request for a `lati` tool | `text` with the gathered text (if any), then `barrier` (§4.4) |
| `tool` (a new call id) | `text` with the gathered text, if any (unless the barrier already closed it), then `tool-call` and `activity` from `activityFor` |
| `tool` completed or failed | `activity: "Thinking"` |
| `thought` | `activity: "Thinking"` (once per run of thoughts) |
| `other` | `heartbeat` |
| `stopReason: end_turn` | the outcome check (§6); if clean, `text` for the remainder, then `done` |
| `stopReason: cancelled`, while Lati is stopping it | the stream ends (Lati interrupted it) |
| `stopReason: cancelled`, not requested | `ProviderFailure transport_error`: "Antigravity stopped without finishing the turn." |
| `stopReason: refusal` | the outcome check, for a reset time; always `ProviderFailure usage_limit` with `discardText`, as T3 Code maps it |
| `stopReason: max_tokens` / `max_turn_requests` | `ProviderFailure validation_error` |
| `stopReason: error`, or anything else | `ProviderFailure provider_error` with `discardText` |

8. Process exit mid-turn becomes `transport_error`, with the stderr tail.

## 5. Choosing and configuring the provider

### 5.1 A provider registry

- **Contracts.** `ProviderId` becomes `z.enum(["claude", "antigravity"])`. `Settings.provider: ProviderId` defaults to `"claude"`, so existing installs don't change.
- **Lookup.** `Providers` is a `Context.Service` with `get(id)` and `detectAll(env, connection)`. `AntigravityAuth` is its own service. The tests' `FakeProvider` keeps working behind `Layer.succeed(Providers, …)`.
- **Engine wiring:**
  - `TurnInput.model` becomes `string | null`.
  - A single `turnModel(settings, "tutor" | "quick")` gives `{ model, effort? }` for the active provider. `turn()` and the Ask chat both use it instead of reading `tutorModel` and `quickModel` directly.
  - `LatiApp.turnEnv()` looks up Claude's status by `id === "claude"`, and adds the proxy only when `settings.provider === "claude"`.
  - `onProviderEvent` completes a `barrier` event's `ack` (§4.4).
  - Both watchdog messages become provider-neutral:
    - "The tutor stopped responding for 3 minutes. Retry, or check the provider in Settings."
    - "The provider kept retrying for 10 minutes, so this step was stopped. Retry later."
- **Detection stays passive** ("never open a session that starts MCP servers… or launches a login flow").
  - Antigravity's `detect` runs `--version` and `acp --help` (cached). It never looks at agy's credential files.
  - `authenticated` and the model list come from Lati's own record, `<dataDir>/providers/antigravity/state.json` (`{ authenticated, models, checkedAt }`). It's written by the last sign-in check or turn. It's machine-local, so it stays out of the database and out of exports.
  - A sign-in error on any turn sets `authenticated: false` and emits a providers update.
- **Busy guard.** A new `engine.anyBusy()` is true when any chat has a running job **or queued jobs**, or any Ask is running. Today's `anyRunning()` sees only running jobs. `anyBusy()` guards provider switches and the Antigravity sign-in actions (§4.3).
- **Quitting during an Ask.** `before-quit` runs `shutdown()` only when `anyRunning()` is true (`main.ts:250`), and Ask fibers aren't counted. Ask fibers also run outside the managed runtime, so nothing interrupts them on quit. The quit gate is changed to count running Asks; `shutdown()` already stops them.
- **Switching provider.** `settings.save` refuses a provider change while `anyBusy()`: "Wait for the tutor to finish, or stop it, then switch."
  - The switch clears every chat's `provider_session_id` and `provider_session_prompt` in the same transaction. Each chat's next turn starts fresh with a recap, the existing lost-session path.
  - Saving a provider change refreshes provider statuses.

### 5.2 Models, effort, and the Ask chat

**Models.**
- `antigravityTutorModel` and `antigravityQuickModel` are `string | null`. `null` means "agy's default", and nothing is sent. Following T3 Code, the UI's "Default" is a sentinel, never a model id.
- The menu lists the `model` values recorded at the last sign-in check: the Gemini models the plan offers to ACP clients. **Check sign-in** re-runs the check and refreshes the list; there's no separate Refresh models button.

**Effort.** v1 has no effort setting for Antigravity: agy's default for the model. Thinking levels are offered per model, and only for the model currently selected (T3 Code looks them up by `category === "thought_level"` after re-reading config options). Mapping Lati's effort onto that waits for fixtures showing the real values. When Antigravity is chosen, the effort menus are hidden.

**Ask chat.**
- It runs the quick model in a one-off session, in a **temp folder**, with no tools and web off. This is T3 Code's `AntigravityTextGeneration` shape, except the reply streams to the learner.
- **How the provider knows.** `TurnInput` gains `ephemeral?: true`, set by the Ask chat (`askAside`) and the sign-in check. A first tool-less tutor turn looks the same otherwise (`resumeSessionId: null`, `tools: []`), and agy ties sessions to their folder, so this can't be guessed. With `ephemeral`, the provider:
  - uses a scoped temp folder;
  - never resumes;
  - emits no `session` event;
  - registers the cleanup below.
- When it ends, Lati removes that session's files from its own profile:
  - `conversations/<id>.db`, with its `-wal`, `-shm` and `-journal` files and `.meta`;
  - `brain/<id>`;
  - `annotations/<id>.pbtxt`.
- The sign-in check's throwaway session is cleaned the same way.
- The cleanup is registered before the session opens, so it runs after agy has exited.
- T3 Code's `removeAntigravitySessionFiles` also parses agy's protobuf metadata to prove the session belongs to the folder. Lati owns the whole profile, so it checks instead that the id:
  - is the one this ephemeral session reported;
  - matches `^[\w-]+$`.

  An ephemeral session id is never stored as a chat's session, so no database check is needed in `packages/providers`.
- The spike checks that a tutor turn and an Ask can run at once on the same profile.

### 5.3 Settings UI

The Connection section becomes **Tutor provider**, with two cards: Claude Code (as today) and Antigravity.

The Antigravity card shows:
- status: version, and signed in, signed out or not yet checked;
- **Sign in** / **Sign out** / **Check sign-in**;
- the code-paste field while signing in;
- the resolved agy path, read-only;
- one line: "Lati runs Google's Antigravity CLI with your Google sign-in. Gemini models only. Usage counts against your Google plan."

The model menus list the chosen provider's models. The Claude proxy and effort settings show only for Claude.

## 6. Errors from the turn outcome (`outcome.ts`)

agy reports an upstream API failure as an ordinary assistant message, then `end_turn`. T3 Code's `AntigravityTurnOutcome.watchAntigravityPromptOutcome` catches these by reading agy's session log. Lati ports it as it is, using `node:sqlite`, which Lati already uses:

1. **The log file.**
   - `sessionId` must match `^[\w-]+$`.
   - The file is `<profile>/antigravity-acp/conversations/<sessionId>.db`. It must be a regular file inside the profile, with no symlink in any path segment (T3 Code's `AntigravityProfilePaths`).
   - Lati opens it read-only with `PRAGMA busy_timeout = 100`, since agy may still have it open.
2. **Baseline.** Before `session/prompt`, Lati reads `max(idx)` from the steps (−1 if there's no file).
3. **After `end_turn` or `refusal`.** Lati looks only at the **last** step with `idx > baseline`. If it is an error step (type 17), the turn fails:

| Last step | `ProviderFailure` |
| --- | --- |
| `QUOTA_EXHAUSTED`, HTTP 429, `RESOURCE_EXHAUSTED` | `usage_limit`, with "It resets at …" when the step has a reset time |
| 403 `VALIDATION_REQUIRED` | `permission_error`: "Google needs you to verify this account", with the `validation_url` from the error when there is one and it parses as `https://` |
| Invalid thinking signature (T3 Code's `INVALID_THINKING_SIGNATURE`) | `provider_error` with `sessionLost: true`: the saved conversation can't be sent any more, so the engine reruns in a fresh session with a recap. T3 Code marks the thread "broken" for the same reason. |
| 404 before the model answered (T3 Code's `reachedModel` check) | `validation_error`: "That Gemini model isn't available to your plan. Pick another in Settings." |
| ≥ 500 | `provider_error` |
| any other error step | `provider_error` |

**Messages.** They come from T3 Code's `API_ERROR`/`STATUS_ERROR` extraction over the step payload, a binary blob read up to 16 KiB. When neither matches, the message is T3 Code's fixed "Antigravity stopped this turn because of an error.", never raw payload. Every failure here carries `discardText`.

**What isn't a failure.** An error agy recovered from earlier in the turn isn't the last step, so it doesn't fail a good turn. If the file is missing or its schema differs, the check reports nothing and the turn ends as `done`. Lati's `missingTools` check still catches a step that didn't finish its work. Only error steps are read, and nothing in the file is a credential.

**The error's text never becomes the tutor's words.** By the time the outcome is known, the error text has streamed as deltas. Today `turn()`'s `Effect.ensuring` saves `live.streaming` however the turn ends (`engine.ts:1876`), and a failed step keeps what it wrote.

So `ProviderFailure` gains `discardText: Schema.optional(Schema.Boolean)`, set by the outcome check, `refusal` and `error`. `turn()` changes from `Effect.ensuring` to `Effect.onExit`. On a failure with `discardText`, it:
- doesn't save `live.streaming`;
- emits a `chat.delta` with empty text for that part, to clear what's on screen;
- deletes the job's tutor message if it has no other parts, and resets `ctx.messageId` to null.

Engine test: a provider streams text, then fails with `discardText`. The chat ends with the failure notice and no tutor text.

**Watchdogs.** The 3-minute stall and 20-minute turn limits apply unchanged: every ACP update is at least a heartbeat. Spike item 6 measures how long agy stays silent during its own retries. If that can pass 3 minutes, the stall limit for Antigravity turns gets raised to fit.

## 7. What changes, file by file

| Where | Change |
| --- | --- |
| `packages/effect-acp/` | New, vendored (§3.1). |
| `packages/providers/src/acp/session.ts`, `events.ts`, `stderr.ts` | New: the generic runtime (§3.2). |
| `packages/providers/src/antigravity/` | New: `installation.ts`, `profile.ts`, `auth.ts`, `policy.ts`, `outcome.ts`, `provider.ts`. |
| `packages/providers/src/mcp-endpoint.ts` (and `mcp-bridge.ts` + a `bridge.js` build entry only if HTTP fails) | New (§4.4). |
| `packages/providers/src/types.ts` | `Providers` and `AntigravityAuth` services. `TurnInput.model: string \| null`. `ProviderFailure.discardText`. `ProviderEvent` gains `{ type: "barrier"; ack: Deferred<void> }`. `TurnInput.ephemeral`. |
| `packages/providers/src/claude.ts` | `activityFor` moves to a shared module and learns agy's tool titles. No behaviour change. |
| `packages/contracts` | `ProviderId`, `Settings.provider`, `antigravityTutorModel`/`QuickModel`, `ProviderStatus.models?` and `checkedAt?`. RPCs: `providers.signIn`, `providers.submitSignInCode`, `providers.cancelSignIn`, `providers.signOut`, `providers.checkSignIn`. |
| `apps/desktop/src/server/engine.ts` | `turnModel()`; `onExit` with `discardText`; `barrier` acknowledged before the `isStopping` filter (with `Deferred.doneUnsafe`, since `onProviderEvent` runs in `Effect.sync`); `anyBusy()`; Ask passes `ephemeral: true`; provider-neutral watchdog messages; a fresh session when the prompt ids change (only if §4.6 needs it). |
| `apps/desktop/src/server/app.ts`, `repo.ts`, `db.ts` | Route through `Providers`. `turnEnv()` checks the provider. `settings.save` and the sign-in RPCs refuse while busy, and clear sessions on a switch or sign-out. Migration: `chats.provider_session_prompt` (only if §4.6 needs it). |
| `apps/desktop/src/main.ts` | `AppHost.openExternal`. The quit gate counts running Asks. |
| `apps/web/src/routes/Settings.tsx` | The Tutor provider section (§5.3). |

The domain logic, the editable prompts and `learning-core` are untouched. The one Antigravity line in §4.6 lives in `policy.ts`.

## 8. Tests

T3 Code's rule: prove adapter behaviour with **replay fixtures recorded from the real agent**; use hand-written frames only for pure logic and failure paths the real agent can't produce on demand.

**Fixtures.** `packages/providers/test/fixtures/antigravity/*.ndjson`, recorded from agy 1.5.22+, with tokens and emails scrubbed:
1. a plain answer;
2. text, then two `lati` MCP calls (permission requests included);
3. a denied shell command;
4. a denied file read through `fs/read_text_file`;
5. resume;
6. resume of an unknown session;
7. Stop mid-stream;
8. a signed-out start (the stdout sign-in line, and the no-browser `-32603`).

A fake agent replays each fixture over stdio, and the real `AcpSession` and provider run against it.

**Unit tests:**
- environment building, including `SSH_CONNECTION` and every stripped variable;
- version resolution, including unparsable and below-floor versions, and the handshake check;
- sign-in URL and pasted-code validation;
- the sign-in-required predicate against fixture 8;
- the permission table, including:
  - spoofed titles;
  - `CommandLine` present on an MCP or web title;
  - a tool outside this turn's set;
  - file-search `kind`;
  - an `interaction_*` request with no reject option;
- `stopReason` mapping, including an unrequested `cancelled` and `error`;
- the outcome classifier on a SQLite file built in the test: baseline, recovered mid-turn error, last-step error, unknown error with the fixed message, missing file, symlinked path segment;
- the MCP endpoint's auth and Origin checks;
- the delivery barrier: text still queued when the permission request arrives, then `ask`; a call with no grant; two parallel calls to one tool; Stop during a barrier;
- the permission order: an `interaction_*` request titled like a `lati` tool; a command field on every allow row; no `allow_once` option;
- resume without the resume capability fails with `sessionLost`;
- the sign-in state: a turn and a provider switch refused during sign-in; overlapping sign-in actions refused.

**Engine tests** (`FakeProvider` behind `Providers`):
- `discardText` leaves no tutor text;
- a `barrier` is acknowledged only after the text before it is in `ctx.parts` (or `ctx.heldText` when `holdText` is set), and `ask` right after text keeps the text;
- a `barrier` arriving while the turn is stopping is still acknowledged;
- a provider switch and a sign-out are refused while a job runs, a job is queued, or an Ask runs; afterwards sessions are cleared, so the next turn carries a recap;
- the quit budget is met: teardown under 2 s with a provider that ignores cancel.

**By hand on mac14 before merge:**
- sign in, set up a goal, measure, teach and practice on Gemini;
- Ask during a tutor turn;
- Stop mid-turn, quit mid-turn and quit mid-Ask (no orphaned `agy`, checked with `pgrep`);
- sign out (the learner's own agy login still works).

## 9. Out of scope

- **Usage limits.** No `agy usage`, no token copying.
- **The managed runtime download**, auto-update, multiple Google accounts, and a binary-path setting.
- **Other sign-in methods:** Gemini API key, Gemini Enterprise, Vertex.
- **Effort and thinking level** for Antigravity (§5.2).
- **Claude or GPT through Antigravity.** ACP clients don't get them.
- **A generic "any ACP agent" option.**
- **Keeping agy running between turns**, unless the spike says startup is too slow (§3.2).

## 10. Spike before building

A half-day on mac14 with real agy 1.5.22+. It records the fixtures as it goes and settles:

1. **`_meta` system prompt.**
   - Is it advertised?
   - Does `session/resume` apply a changed one, and does it replace or add to the earlier one? This decides §4.6.
   - Count refused native-tool attempts per turn across the fixture lessons, with the Antigravity line in place.
2. **Startup cost** of `initialize` → `session/resume`. This decides one process per turn (§3.2).
3. **Permissions and reads (ship gate).** In `default` mode:
   - Does agy ask before shell, edit, web and **MCP** calls, and does it offer `allow_once`? MCP decides where the barrier sits (§4.4).
   - Do `list_dir`, grep, find or any other native tool read outside `cwd` (in `$HOME` or the profile) without asking? If so, can a supported profile setting exclude them?
   - Does it send `fs/read_text_file` once the capability is on?
   - Antigravity doesn't ship if agy runs a shell command without a permission request, or reads outside `cwd` in a way that can be neither excluded nor contained (§4.5).
4. **Exact titles** for MCP, web search and URL-reading tool calls (§4.4, §4.5).
5. **HTTP MCP directly**, and whether tools injected through `session/new` are there for the very first prompt. T3 Code waits up to 5 s for profile MCP servers, and with one process per turn every prompt is a first prompt. If HTTP works, the stdio bridge is dropped (§4.4).
6. **Silence during retries:** the longest gap with no update while agy retries upstream errors (§6).
7. **Concurrency and cleanup:** a tutor turn and an Ask at once on one profile, and that the session-file cleanup leaves nothing behind.
8. **Outcome log shape:** the error-step shape for a 429 or quota error, if one can be triggered. Otherwise it comes from T3 Code's tests.

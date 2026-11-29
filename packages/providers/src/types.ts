import type { FailureClass, ProviderStatus } from "@lati/contracts";
import type { z } from "zod";

/**
 * Provider-neutral interface, shaped after T3 Code's provider adapters.
 * One call to `runTurn` is one agent turn. Codex and ACP adapters slot in
 * behind the same interface later.
 */

export interface ToolResult {
  text: string;
  isError?: boolean;
}

export interface TurnTool {
  name: string;
  description: string;
  shape: z.ZodRawShape;
  handler: (input: unknown) => Promise<ToolResult>;
}

export interface TurnInput {
  /** Empty working folder for this chat, inside the app's data directory. */
  cwd: string;
  /** Provider session to continue, if any. */
  resumeSessionId: string | null;
  systemPrompt: string;
  prompt: string;
  model: string;
  tools: TurnTool[];
  signal: AbortSignal;
  env: Record<string, string | undefined>;
}

export type ProviderEvent =
  | { type: "session"; sessionId: string }
  | { type: "text-delta"; text: string }
  /** A complete assistant text block. */
  | { type: "text"; text: string }
  | { type: "tool-call"; name: string }
  | { type: "activity"; label: string }
  | { type: "retry"; attempt: number; maxRetries: number; message: string }
  /** Any other provider activity; keeps the stall watchdog from firing during long thinking or tool calls. */
  | { type: "heartbeat" }
  | { type: "done" }
  | { type: "error"; failure: FailureClass; message: string; sessionLost?: boolean };

/** How to reach the provider, from the user's settings. */
export interface ConnectionOptions {
  mode: "auto" | "account" | "proxy";
  proxy: { url: string; token: string } | null;
}

export interface ProviderAdapter {
  readonly id: ProviderStatus["id"];
  detect(env: Record<string, string | undefined>, connection?: ConnectionOptions): Promise<ProviderStatus>;
  runTurn(input: TurnInput): AsyncIterable<ProviderEvent>;
}

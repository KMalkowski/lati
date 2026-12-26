import { FailureClass, type ProviderStatus } from "@lati/contracts";
import { Context, type Effect, Schema, type Stream } from "effect";
import type { z } from "zod";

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
  cwd: string;
  resumeSessionId: string | null;
  systemPrompt: string;
  prompt: string;
  model: string | null;
  tools: TurnTool[];
  env: Record<string, string | undefined>;
  effort?: "low" | "medium" | "high" | "xhigh" | "max";
  noWeb?: boolean;
  /** Granted by the host only; paired browsers never set this. */
  desktopAccess?: boolean;
  /** Asked right before the agent is launched: false launches nothing. */
  shouldStart?: () => boolean;
  ephemeral?: boolean;
}

export type ProviderEvent =
  | { type: "session"; sessionId: string }
  | { type: "text-delta"; text: string }
  | { type: "text"; text: string }
  /** `urgent`: shown even once the turn only has to end. */
  | { type: "activity"; label: string; urgent?: boolean }
  | { type: "retry"; attempt: number; maxRetries: number; message: string }
  /** Keeps the stall watchdog from firing during long thinking or tool calls. */
  | { type: "heartbeat" }
  /** The provider waits for `ack`: call it once every earlier event is handled, even while stopping. */
  | { type: "barrier"; ack: () => void }
  | { type: "done" };

export class ProviderFailure extends Schema.TaggedError<ProviderFailure>()("ProviderFailure", {
  failure: Schema.Literals(FailureClass.options),
  message: Schema.String,
  sessionLost: Schema.optional(Schema.Boolean),
  /** The streamed text was the provider's error, not the tutor's words. */
  discardText: Schema.optional(Schema.Boolean),
}) {}

/** How long an agent may go quiet, and how long a turn or a quick question may take. */
export interface TurnLimits {
  stallMs: number;
  turnMs: number;
  quickMs: number;
}

export interface ConnectionOptions {
  mode: "auto" | "account" | "proxy";
  proxy: { url: string; token: string } | null;
  verified?: boolean;
}

export class Provider extends Context.Service<
  Provider,
  {
    limits: TurnLimits;
    detect(env: Record<string, string | undefined>, connection?: ConnectionOptions): Effect.Effect<ProviderStatus>;
    runTurn(input: TurnInput): Stream.Stream<ProviderEvent, ProviderFailure>;
  }
>()("lati/providers/Provider") {}

export type ProviderService = Provider["Service"];

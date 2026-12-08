import { FailureClass, type ProviderStatus } from "@lati/contracts";
import { Context, type Effect, Schema, type Stream } from "effect";
import type { z } from "zod";

/**
 * Provider-neutral interface, shaped after T3 Code's provider adapters. One `runTurn` is one agent turn: a stream of
 * events that ends when the turn does, fails with a `ProviderFailure`, and closes the agent's process when it's
 * interrupted (Stop, a superseded step, quitting). Codex and ACP adapters slot in behind the same service later.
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
  /** null: the provider's default model. */
  model: string | null;
  tools: TurnTool[];
  env: Record<string, string | undefined>;
  /** How hard the model thinks; unset leaves it to Claude Code's default for the model. */
  effort?: "low" | "medium" | "high" | "xhigh" | "max";
  /** Leave out web search and fetch (a quick answer from what's on the page). */
  noWeb?: boolean;
  /** Asked right before the agent is launched: false (the step was stopped meanwhile) and nothing is launched. */
  shouldStart?: () => boolean;
  /** A one-off turn (Ask, a sign-in check): never resumed, no session reported, its files cleaned up. */
  ephemeral?: boolean;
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
  /**
   * Everything before it has to be handled before the provider goes on (a tool call waits on it). The engine calls
   * `ack` once it has handled every earlier event, even while the turn is stopping.
   */
  | { type: "barrier"; ack: () => void }
  | { type: "done" };

/** A turn that couldn't finish, classed the way T3 Code classes failures. */
export class ProviderFailure extends Schema.TaggedError<ProviderFailure>()("ProviderFailure", {
  failure: Schema.Literals(FailureClass.options),
  message: Schema.String,
  /** A `--resume` whose session is gone: run again without it. */
  sessionLost: Schema.optional(Schema.Boolean),
  /** What the turn streamed was the provider's error text, not the tutor's words: drop it. */
  discardText: Schema.optional(Schema.Boolean),
}) {}

/** How to reach the provider, from the user's settings. */
export interface ConnectionOptions {
  mode: "auto" | "account" | "proxy";
  proxy: { url: string; token: string } | null;
}

/** The tutor's agent. */
export class Provider extends Context.Service<
  Provider,
  {
    readonly id: ProviderStatus["id"];
    /** Installed, signed in, and by which route. Never fails: what's wrong is in the status's message. */
    detect(env: Record<string, string | undefined>, connection?: ConnectionOptions): Effect.Effect<ProviderStatus>;
    runTurn(input: TurnInput): Stream.Stream<ProviderEvent, ProviderFailure>;
  }
>()("lati/providers/Provider") {}

export type ProviderService = Provider["Service"];

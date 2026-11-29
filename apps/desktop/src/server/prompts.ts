import { PromptId, type PromptView } from "@lati/contracts";
import { DEFAULT_PROMPTS, promptHash } from "@lati/learning-core";
import type { Repo } from "./repo.ts";

/** Default prompts plus the user's edits (stored in SQLite). */
export class Prompts {
  constructor(private readonly repo: Repo) {}

  body(id: PromptId): string {
    return this.repo.promptOverride(id)?.body ?? DEFAULT_PROMPTS[id].body;
  }

  /** Version recorded on every job: the hash of the body actually sent. */
  version(id: PromptId): string {
    return promptHash(this.body(id));
  }

  view(id: PromptId): PromptView {
    const def = DEFAULT_PROMPTS[id];
    const override = this.repo.promptOverride(id);
    const defaultHash = promptHash(def.body);
    return {
      id,
      title: def.title,
      description: def.description,
      body: override?.body ?? def.body,
      defaultBody: def.body,
      edited: override !== null,
      defaultChanged: override !== null && override.baseHash !== defaultHash,
    };
  }

  list(): PromptView[] {
    return PromptId.options.map((id) => this.view(id));
  }

  save(id: PromptId, body: string): PromptView {
    const def = DEFAULT_PROMPTS[id];
    if (body.trim() === def.body.trim()) this.repo.deletePrompt(id);
    else this.repo.savePrompt(id, body, promptHash(def.body));
    return this.view(id);
  }

  reset(id: PromptId): PromptView {
    this.repo.deletePrompt(id);
    return this.view(id);
  }
}

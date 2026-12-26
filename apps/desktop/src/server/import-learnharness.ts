import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import type { ImportResult } from "@lati/contracts";
import { Effect, Option, Schema } from "effect";
import { normalizeStatement, parseLhGraph } from "@lati/learning-core";
import { transaction } from "./db.ts";
import { BusyEdgeError, LoopError, UNTITLED_NOTES, UNTITLED_SESSION, type Repo } from "./repo.ts";

export class LhImportError extends Schema.TaggedError<LhImportError>()("LhImportError", { message: Schema.String }) {}

const exists = (file: string) => Effect.promise(() => stat(file).then(() => true, () => false));

export const resolveLhDataDir = Effect.fn("resolveLhDataDir")(function* (input: string) {
  for (const dir of [input, path.join(input, "data"), path.dirname(input)]) {
    if (yield* exists(path.join(dir, "graph", "nodes.jsonl"))) return dir;
  }
  return yield* new LhImportError({ message: `No LearnHarness graph found in ${input}. Pick the "data" folder inside LearnHarness's app data.` });
});

const readLedger = (file: string) =>
  Effect.tryPromise({
    try: () => readFile(file, "utf8"),
    catch: (error) => error as NodeJS.ErrnoException,
  });
const readFailed = (file: string) => (error: NodeJS.ErrnoException) => new LhImportError({ message: `Couldn't read ${path.basename(file)}: ${error.message}` });
const readRequired = (file: string) => readLedger(file).pipe(Effect.mapError(readFailed(file)));
const readOptional = (file: string) =>
  readLedger(file).pipe(Effect.catch((error) => (error.code === "ENOENT" ? Effect.succeed(null) : Effect.fail(readFailed(file)(error)))));

const ChatRecord = Schema.fromJsonString(Schema.Struct({ id: Schema.optional(Schema.Unknown), title: Schema.optional(Schema.Unknown) }));
const isString = Schema.is(Schema.String);
const readChatTitles = Effect.fnUntraced(function* (chatsDir: string) {
  const titles: Record<string, string> = {};
  const files = yield* Effect.promise(() => readdir(chatsDir).then((all) => all.filter((f) => f.endsWith(".json")), () => [] as string[]));
  for (const f of files) {
    const text = yield* Effect.promise(() => readFile(path.join(chatsDir, f), "utf8").then((t) => t, () => null));
    const record = text === null ? Option.none() : Schema.decodeUnknownOption(ChatRecord)(text);
    if (Option.isNone(record)) continue;
    const id = isString(record.value.id) ? record.value.id : f.replace(/\.json$/, "");
    if (isString(record.value.title) && record.value.title.trim()) titles[id] = record.value.title.trim();
  }
  return titles;
});

export const importLearnHarness = Effect.fn("importLearnHarness")(function* (repo: Repo, input: string) {
  const dataDir = yield* resolveLhDataDir(input);
  const graphDir = path.join(dataDir, "graph");
  const nodesJsonl = yield* readRequired(path.join(graphDir, "nodes.jsonl"));
  const chainsJsonl = yield* readOptional(path.join(graphDir, "chains.jsonl"));
  const formatJson = yield* readOptional(path.join(graphDir, "format.json"));
  const chatTitles = yield* readChatTitles(path.join(dataDir, "chats"));
  const bundle = yield* Effect.try({
    try: () => parseLhGraph({ nodesJsonl, chainsJsonl, formatJson, chatTitles }),
    catch: (error) => new LhImportError({ message: error instanceof Error ? error.message : String(error) }),
  });

  const result: ImportResult = { claims: 0, mergedClaims: 0, edges: 0, skippedEdges: 0, sessions: 0, warnings: [...bundle.warnings] };
  transaction(repo.db, () => {
    const idMap = new Map<string, string>();
    const sessions = new Set<string>();
    for (const node of bundle.nodes) {
      const origin = `lh:${node.id}`;
      const sameKey = repo.claimByOrigin(origin) ? null : repo.committedClaimByNorm(normalizeStatement(node.statement));
      const existing = repo.claimByOrigin(origin) ?? sameKey;
      let claimId: string;
      if (existing) {
        repo.mergeAliases(existing.id, node.aliases);
        if (sameKey) repo.setOrigin(existing.id, origin);
        claimId = existing.id;
        result.mergedClaims++;
      } else {
        claimId = repo.insertClaim({
          name: node.name,
          statement: node.statement,
          aliases: node.aliases,
          origin,
          jobId: null,
          createdAt: node.createdAt,
        }).id;
        repo.insertEvidence({ claimId, type: "taught", confidence: null, chatId: null, goalId: null, note: "Imported from LearnHarness", jobId: null });
        result.claims++;
      }
      idMap.set(node.id, claimId);
      for (const p of node.provenance) {
        const isNotes = p.chatId.startsWith("src_");
        const label = bundle.sessionTitles[p.chatId] ?? (isNotes ? UNTITLED_NOTES : UNTITLED_SESSION);
        repo.addSource(claimId, isNotes ? "lh_notes" : "lh_session", p.chatId, label, null);
        sessions.add(p.chatId);
      }
    }
    result.sessions = sessions.size;

    const edges = repo.allEdges(null);
    let selfLinks = 0;
    let busyLinks = 0;
    for (const chain of bundle.chains) {
      const conclusion = idMap.get(chain.conclusion)!;
      for (const premise of chain.premises) {
        const from = idMap.get(premise)!;
        if (from === conclusion) {
          selfLinks++;
          continue;
        }
        try {
          if (repo.insertEdge(from, conclusion, null, `lh:${chain.id}`, edges)) result.edges++;
        } catch (error) {
          if (error instanceof LoopError) result.skippedEdges++;
          else if (error instanceof BusyEdgeError) busyLinks++;
          else throw error;
        }
      }
    }
    if (result.skippedEdges > 0) result.warnings.push(`Skipped ${result.skippedEdges} link(s) that would have created a loop.`);
    if (selfLinks > 0) result.warnings.push(`Skipped ${selfLinks} link(s) from a claim to itself.`);
    if (busyLinks > 0) result.warnings.push(`Skipped ${busyLinks} link(s) a running lesson is adding right now; import again later to pick them up.`);
    repo.recordImport("learnharness", dataDir, result);
  });
  return result;
});

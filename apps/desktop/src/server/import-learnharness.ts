import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import type { ImportResult } from "@lati/contracts";
import { normalizeStatement, parseLhGraph } from "@lati/learning-core";
import { transaction } from "./db.ts";
import { BusyEdgeError, LoopError, UNTITLED_NOTES, UNTITLED_SESSION, type Repo } from "./repo.ts";

/**
 * Imports a LearnHarness data folder into the graph. Accepts the data folder
 * itself (…/LearnHarness/data), its parent, or its graph/ folder. Re-importing
 * is safe: claims are matched by their LearnHarness id (origin "lh:<id>").
 * Only graph ledgers and chat titles are read — never auth.json or keys.
 */
export async function resolveLhDataDir(input: string): Promise<string> {
  const candidates = [input, path.join(input, "data"), path.dirname(input)];
  for (const dir of candidates) {
    try {
      await stat(path.join(dir, "graph", "nodes.jsonl"));
      return dir;
    } catch {
      // try the next one
    }
  }
  throw new Error(`No LearnHarness graph found in ${input}. Pick the "data" folder inside LearnHarness's app data.`);
}

/** Missing file → null. Any other read error is real and stops the import. */
async function readOptional(file: string): Promise<string | null> {
  try {
    return await readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new Error(`Couldn't read ${path.basename(file)}: ${(error as Error).message}`, { cause: error });
  }
}

async function readChatTitles(chatsDir: string): Promise<Record<string, string>> {
  const titles: Record<string, string> = {};
  let files: string[];
  try {
    files = (await readdir(chatsDir)).filter((f) => f.endsWith(".json"));
  } catch {
    return titles;
  }
  for (const f of files) {
    try {
      const record = JSON.parse(await readFile(path.join(chatsDir, f), "utf8")) as { id?: unknown; title?: unknown };
      const id = typeof record.id === "string" ? record.id : f.replace(/\.json$/, "");
      if (typeof record.title === "string" && record.title.trim()) titles[id] = record.title.trim();
    } catch {
      // a chat file we can't read only costs us a label
    }
  }
  return titles;
}

export async function importLearnHarness(repo: Repo, input: string): Promise<ImportResult> {
  const dataDir = await resolveLhDataDir(input);
  const graphDir = path.join(dataDir, "graph");
  const bundle = parseLhGraph({
    nodesJsonl: await readFile(path.join(graphDir, "nodes.jsonl"), "utf8"),
    chainsJsonl: await readOptional(path.join(graphDir, "chains.jsonl")),
    formatJson: await readOptional(path.join(graphDir, "format.json")),
    chatTitles: await readChatTitles(path.join(dataDir, "chats")),
  });

  const result: ImportResult = { claims: 0, mergedClaims: 0, edges: 0, skippedEdges: 0, sessions: 0, warnings: [...bundle.warnings] };
  transaction(repo.db, () => {
    const idMap = new Map<string, string>();
    const sessions = new Set<string>();
    for (const node of bundle.nodes) {
      const origin = `lh:${node.id}`;
      // Same LearnHarness id, or (first import) a committed Lati claim saying exactly the same thing.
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
        // LearnHarness records what was taught, not what was verified.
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
}

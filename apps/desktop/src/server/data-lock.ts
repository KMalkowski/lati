import path from "node:path";
import { DatabaseSync } from "node:sqlite";

/**
 * Holds a data folder for this process. A second one would take the first one's running jobs for crashed and undo them.
 * SQLite's own file lock, so it goes with the process, however that ends.
 */
export function lockDataDir(dataDir: string): () => void {
  const lock = new DatabaseSync(path.join(dataDir, "lati.lock"));
  try {
    lock.exec("BEGIN EXCLUSIVE");
  } catch (error) {
    lock.close();
    if ((error as { errcode?: number }).errcode !== 5) throw error;
    throw new Error(`Lati is already running with the data in ${dataDir}. Close it there first.`, { cause: error });
  }
  return () => {
    if (lock.isOpen) lock.close();
  };
}

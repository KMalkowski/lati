import { execFile } from "node:child_process";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

export async function readMaterial(file: string) {
  const ext = path.extname(file).toLowerCase();
  const plain = [".txt", ".md"].includes(ext);
  const info = await stat(file);
  if (!info.isFile() || info.size > (plain ? 2 : 30) * 1024 * 1024) throw new Error("Choose a smaller file (2 MB for text, 30 MB for PDFs and images).");
  let raw: string;
  if (plain) raw = await readFile(file, "utf8");
  else {
    if (![".pdf", ".png", ".jpg", ".jpeg", ".heic"].includes(ext)) throw new Error("Choose a PDF, picture, text or Markdown file.");
    try {
      raw = (await promisify(execFile)(path.join(import.meta.dirname, "read-material"), [file], { timeout: 60000 })).stdout;
    } catch {
      throw new Error("Couldn’t read this file. Try a shorter excerpt or paste the text.");
    }
  }
  const content = raw.trim();
  if (!content || content.includes("\0")) throw new Error("No readable text found. Try an unlocked document or a clearer picture.");
  return { name: path.basename(file), text: content.slice(0, 16000), truncated: content.length > 16000 || raw.endsWith("\f") };
}

import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import type { Saved } from "./card-guesser.ts";

export function loadSaved(file: URL): Saved {
  if (!existsSync(file)) return { viewersCanStart: true, scores: [] };
  return JSON.parse(readFileSync(file, "utf8"));
}

export function writeSaved(file: URL, saved: Saved) {
  // Finish a second file before replacing the first, so a crash halfway can't damage the scores.
  const draft = new URL(`${file}.new`);
  writeFileSync(draft, JSON.stringify(saved, null, 2));
  renameSync(draft, file);
}

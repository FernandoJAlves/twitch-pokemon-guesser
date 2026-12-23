import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";

/** What was last written to the file, or `empty` if nothing was yet. */
export function loadSaved<T>(file: URL, empty: T): T {
  return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : empty;
}

export function writeSaved(file: URL, value: unknown) {
  mkdirSync(new URL(".", file), { recursive: true });
  // Finish a second file before replacing the first, so a crash halfway can't damage it.
  const draft = new URL(`${file}.new`);
  // Other users of this computer can't read it, because the Twitch login is kept this way too.
  writeFileSync(draft, JSON.stringify(value, null, 2), { mode: 0o600 });
  renameSync(draft, file);
}

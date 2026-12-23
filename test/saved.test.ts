import assert from "node:assert/strict";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { pathToFileURL } from "node:url";
import { loadSaved, writeSaved } from "../src/saved.ts";

let folder: URL;
before(async () => {
  folder = pathToFileURL(`${await mkdtemp(join(tmpdir(), "saved-"))}/`);
});
after(() => rm(folder, { recursive: true }));

test("scores survive a restart", async () => {
  const file = new URL("game.json", folder);
  const empty = { viewersCanStart: true, scores: [] };
  assert.deepEqual(loadSaved(file, empty), empty);

  writeSaved(file, { viewersCanStart: true, scores: [{ id: "1", name: "Misty", points: 1 }] });
  const latest = { viewersCanStart: false, scores: [{ id: "1", name: "Misty", points: 2 }] };
  writeSaved(file, latest);
  assert.deepEqual(loadSaved(file, empty), latest);
  assert.deepEqual(await readdir(folder), ["game.json"]);
});

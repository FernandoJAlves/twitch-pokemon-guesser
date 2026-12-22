import assert from "node:assert/strict";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { createGameServer } from "../src/server.ts";

const server = createGameServer();
let origin: string;

before(async () => {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(() => {
  server.closeAllConnections();
  server.close();
});

function redeem(body: string) {
  return fetch(`${origin}/fake-redemption`, { method: "POST", body });
}

test("a redemption reaches an open overlay", async () => {
  const redemption = { viewer: "Ash", reward: "Reveal a clue" };
  const events = await fetch(`${origin}/events`);
  const reader = events.body!.pipeThrough(new TextDecoderStream()).getReader();

  assert.equal((await redeem(JSON.stringify(redemption))).status, 204);

  const { value } = await reader.read();
  assert.equal(value, `data: ${JSON.stringify(redemption)}\n\n`);
  await reader.cancel();
});

test("an invalid redemption is rejected", async () => {
  assert.equal((await redeem("not json")).status, 400);
  assert.equal((await redeem(JSON.stringify({ viewer: "Ash" }))).status, 400);
});

test("the overlay and dev pages are served", async () => {
  for (const path of ["/", "/overlay"]) {
    const response = await fetch(origin + path);
    assert.equal(response.status, 200);
    assert.match(await response.text(), /<!doctype html>/);
  }
  assert.equal((await fetch(`${origin}/missing`)).status, 404);
});

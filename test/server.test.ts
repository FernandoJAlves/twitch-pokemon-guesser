import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, before, test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { CardGuesser } from "../src/card-guesser.ts";
import { createGameServer } from "../src/server.ts";
import { settings } from "../src/settings.ts";
import { Twitch } from "../src/twitch.ts";
import { FakeTwitch } from "./fake-twitch.ts";

const folder = pathToFileURL(`${await mkdtemp(join(tmpdir(), "pictures-"))}/`);
const cards = [{ name: "Pikachu", file: "a1.webp", nameAlsoAt: [] }];
const game = new CardGuesser(
  cards,
  // A real break would keep the tests running for ten more minutes.
  { ...settings, breakMinutes: 0 },
  { viewersCanStart: true, scores: [] },
);
const fake = new FakeTwitch();
await fake.open();
const twitch = new Twitch(game, { ...settings, twitchClientId: fake.clientId }, new URL("twitch.json", folder), {
  addresses: fake.addresses,
});
const server = createGameServer(game, twitch, cards, folder);
let origin: string;

before(async () => {
  await writeFile(new URL("a1.webp", folder), "picture");
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  game.stop();
  while (game.state.breakEndsAt !== null) await setImmediate();
});

after(async () => {
  server.closeAllConnections();
  server.close();
  fake.close();
  await rm(folder, { recursive: true });
});

function send(path: string, body = {}) {
  return fetch(origin + path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

/** Connects like a page does, then gives one kind of message at a time. */
async function connect(kind: "message" | "refund") {
  const { body } = await fetch(`${origin}/events`);
  async function* messages() {
    let text = "";
    for await (const chunk of body!.pipeThrough(new TextDecoderStream())) {
      const parts = (text + chunk).split("\n\n");
      text = parts.pop()!;
      for (const part of parts) {
        const [, event = "message", data] = /^(?:event: (\w+)\n)?data: (.*)$/.exec(part)!;
        if (event === kind) yield JSON.parse(data!);
      }
    }
  }
  return messages();
}

test("a page gets the current game when it opens, then every change", async () => {
  await send("/start");
  const updates = await connect("message");
  const nextScreen = async () => (await updates.next()).value.screen;

  const first = (await updates.next()).value;
  assert.equal(first.screen.card.open.length, 1);
  assert.deepEqual(first.twitch, { stage: "off", problem: null });
  await send("/test/unlock", { viewer: "Misty" });
  assert.equal((await nextScreen()).card.open.length, 2);
  await send("/skip");
  assert.equal((await nextScreen()).name, "Pikachu");
  await send("/stop");
  assert.deepEqual(await nextScreen(), { stage: "idle" });
  await updates.return();
});

test("fake viewers can play a card, and open pages hear about every refund", { timeout: 10_000 }, async () => {
  const refunds = await connect("refund");
  const nextRefund = async () => (await refunds.next()).value;

  await send("/test/unlock", { viewer: "Misty" });
  assert.deepEqual(await nextRefund(), { viewer: "Misty", points: settings.unlockPrice });

  await send("/test/start", { viewer: "Misty" });
  await send("/test/unlock", { viewer: "Brock" });
  await send("/test/unlock", { viewer: "misty" });
  await send("/test/chat", { viewer: "Misty", message: "!raichu" });
  assert.equal(game.state.screen.stage, "guessing");
  await send("/test/chat", { viewer: "Misty", message: "!pikachu" });
  assert.equal(game.state.screen.stage, "solved");
  assert.deepEqual(await nextRefund(), { viewer: "misty", points: settings.unlockPrice });

  await send("/stop");
  assert.deepEqual(await nextRefund(), { viewer: "Misty", points: settings.startPrice });
  await refunds.return();
});

test("the control page can connect Twitch, which switches off the fake viewers", { timeout: 10_000 }, async () => {
  const updates = await connect("message");
  const wait = async (stage: string) => {
    for (;;) {
      const { twitch } = (await updates.next()).value;
      if (twitch.stage === stage) return twitch;
    }
  };

  await send("/twitch/log-in");
  const { code, link } = await wait("code");
  assert.ok(link.endsWith(code));
  assert.equal((await send("/test/chat", { viewer: "Misty", message: "hi" })).status, 204);
  fake.approveCode();
  assert.deepEqual(await wait("on"), { stage: "on", channel: fake.channel.name });

  for (const path of ["/test/start", "/test/unlock", "/test/chat"]) {
    assert.equal((await send(path, { viewer: "Misty", message: "!pikachu" })).status, 409, path);
  }
  assert.equal(game.state.screen.stage, "idle");

  await send("/twitch/log-out");
  assert.deepEqual(await wait("off"), { stage: "off", problem: null });
  assert.equal((await send("/test/start", { viewer: "Misty" })).status, 204);
  assert.equal(game.state.screen.stage, "guessing");
  await updates.return();
});

test("the control page can switch off games started by viewers", async () => {
  await send("/viewer-starts", { allowed: false });
  assert.equal(game.state.viewersCanStart, false);
  await send("/viewer-starts", { allowed: true });
  assert.equal(game.state.viewersCanStart, true);
});

test("other websites can't play the game", async () => {
  // Without asking first, a browser only sends these types to another website's address.
  for (const type of ["text/plain", "application/x-www-form-urlencoded", "multipart/form-data"]) {
    const response = await fetch(`${origin}/start`, {
      method: "POST",
      headers: { "Content-Type": type },
      body: "{}",
    });
    assert.equal(response.status, 415);
  }
  const question = await fetch(`${origin}/start`, { method: "OPTIONS" });
  assert.equal(question.headers.get("access-control-allow-origin"), null);
  assert.equal(game.state.screen.stage, "idle");
});

test("the page with all cards gets every name and its picture", async () => {
  const list = await (await fetch(`${origin}/cards.json`)).json();
  assert.deepEqual(list, [{ name: "Pikachu", image: "/cards/a1.webp" }]);
});

test("pages and pictures are served, and nothing else", async () => {
  for (const path of ["/", "/cards", "/overlay", "/test"]) {
    const response = await fetch(origin + path);
    assert.equal(response.status, 200);
    assert.match(await response.text(), /<!doctype html>/);
  }
  assert.equal(await (await fetch(`${origin}/cards/a1.webp`)).text(), "picture");
  for (const path of ["/missing", "/cards/..%2f..%2fpackage.json", "/package.json"]) {
    assert.equal((await fetch(origin + path)).status, 404, path);
  }
  assert.equal((await send("/missing")).status, 404);
});

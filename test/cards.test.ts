import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, mock, test } from "node:test";
import { pathToFileURL } from "node:url";
import { loadCards, readCardList } from "../src/cards.ts";

let folder: URL;
let website: string;
const requests: string[] = [];

const server = createServer((req, res) => {
  requests.push(req.url!);
  if (req.url === "/page") res.writeHead(200, { "Content-Type": "text/html" }).end("<p>Not a picture</p>");
  else if (req.url === "/gone.webp") res.writeHead(404).end();
  else res.writeHead(200, { "Content-Type": "image/webp" }).end(`picture ${req.url}`);
});

before(async () => {
  folder = pathToFileURL(`${await mkdtemp(join(tmpdir(), "cards-"))}/`);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  website = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => {
  server.close();
  await rm(folder, { recursive: true });
});

async function writeList(cards: unknown) {
  const file = new URL("cards.json", folder);
  await writeFile(file, JSON.stringify(cards));
  return file;
}

test("pictures are downloaded once and then kept", async () => {
  mock.method(console, "log", () => {});
  const list = await writeList([
    { name: "Pikachu", image: `${website}/1.webp` },
    { name: "Tauros", image: `${website}/2.webp`, nameAlsoAt: [66] },
  ]);
  const pictures = new URL("kept/", folder);

  const cards = await loadCards(list, pictures);
  assert.deepEqual(await loadCards(list, pictures), cards);

  assert.deepEqual(requests.sort(), ["/1.webp", "/2.webp"]);
  assert.deepEqual(cards.map(({ name, nameAlsoAt }) => [name, nameAlsoAt]), [["Pikachu", []], ["Tauros", [66]]]);
  assert.equal(await readFile(new URL(cards[0]!.file, pictures), "utf8"), "picture /1.webp");
  assert.doesNotMatch(cards[0]!.file, /pikachu/i);
});

test("a card whose picture can't be downloaded is left out", async () => {
  mock.method(console, "log", () => {});
  const errors = mock.method(console, "error", () => {});
  const list = await writeList([
    { name: "Pikachu", image: `${website}/1.webp` },
    { name: "Gone", image: `${website}/gone.webp` },
    { name: "Page", image: `${website}/page` },
  ]);
  const cards = await loadCards(list, new URL("left-out/", folder));
  assert.deepEqual(cards.map(({ name }) => name), ["Pikachu"]);
  assert.equal(errors.mock.callCount(), 2);
});

test("a mistake in the list says which card it is", async () => {
  const good = { name: "Pikachu", image: `${website}/1.webp` };
  const mistakes: [unknown, RegExp][] = [
    [{ image: good.image }, /^Error: Card 2 .* no "name"/],
    [{ name: "Mew" }, /^Error: Card 2 .*Mew.* link/],
    [{ name: "Mew", image: "mew.webp" }, /^Error: Card 2 .*Mew.* link/],
    [{ ...good, nameAlsoAt: "66" }, /^Error: Card 2 .*Pikachu.* numbers/],
  ];
  for (const [mistake, message] of mistakes) {
    await assert.rejects(readCardList(await writeList([good, mistake])), message);
  }
});

test("the card list in this project has no mistakes", async () => {
  const cards = await readCardList(new URL("../data/cards.json", import.meta.url));
  assert.ok(cards.length > 0);
  assert.equal(new Set(cards.map(({ file }) => file)).size, cards.length, "every card has its own picture");
});

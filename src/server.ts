import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { json } from "node:stream/consumers";
import type { CardGuesser, Redemption } from "./card-guesser.ts";
import type { Card } from "./cards.ts";
import type { Twitch } from "./twitch.ts";

const pages = new Map([
  ["/", "control.html"],
  ["/cards", "cards.html"],
  ["/overlay", "overlay.html"],
  ["/test", "test.html"],
]);

export function createGameServer(game: CardGuesser, twitch: Twitch, cards: Card[], pictures: URL): Server {
  // Each open page holds one response open, so the server can push every change to it.
  const openPages = new Set<ServerResponse>();
  const update = (page: ServerResponse) => {
    page.write(`data: ${JSON.stringify({ ...game.state, twitch: twitch.state })}\n\n`);
  };
  game.on("change", () => openPages.forEach(update));
  twitch.on("change", () => openPages.forEach(update));
  game.on("refund", ({ viewer, cost }) => {
    const refund = JSON.stringify({ viewer: viewer.name, points: cost });
    for (const page of openPages) page.write(`event: refund\ndata: ${refund}\n\n`);
  });

  const actions: Record<string, (body: Record<string, unknown>) => void> = {
    "/start": () => game.start(),
    "/skip": () => game.skip(),
    "/stop": () => game.stop(),
    "/viewer-starts": ({ allowed }) => game.allowViewerStarts(allowed === true),
    "/twitch/log-in": () => twitch.logIn(),
    "/twitch/log-out": () => twitch.logOut(),
    "/test/chat": ({ viewer, message }) => game.chat(fakeViewer(viewer), String(message)),
    "/test/unlock": ({ viewer }) => game.redeemUnlock(fakeRedemption(viewer, game.state.unlockPrice)),
    "/test/start": ({ viewer }) => game.redeemStart(fakeRedemption(viewer, game.state.startPrice)),
  };

  async function get(path: string, res: ServerResponse) {
    const page = pages.get(path);
    const picture = /^\/cards\/([\w.]+)$/.exec(path)?.[1];
    if (page) {
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      res.end(await readFile(new URL(`../public/${page}`, import.meta.url)));
    } else if (picture) {
      res.end(await readFile(new URL(picture, pictures)));
    } else if (path === "/cards.json") {
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify(cards.map(({ name, file }) => ({ name, image: `/cards/${file}` }))));
    } else if (path === "/events") {
      res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
      openPages.add(res);
      res.on("close", () => openPages.delete(res));
      update(res);
    } else {
      res.writeHead(404).end();
    }
  }

  async function post(path: string, req: IncomingMessage, res: ServerResponse) {
    const action = actions[path];
    if (!action) {
      res.writeHead(404).end();
    } else if (req.headers["content-type"] !== "application/json") {
      // Browsers don't let other websites send JSON here, so a link in chat can't play the game.
      res.writeHead(415).end();
    } else if (path.startsWith("/test/") && twitch.loggedIn) {
      // Fake viewers would end up on the same scoreboard as the real ones.
      res.writeHead(409).end();
    } else {
      action((await json(req)) as Record<string, unknown>);
      res.writeHead(204).end();
    }
  }

  return createServer(async (req, res) => {
    const path = URL.parse(req.url ?? "", "http://localhost")?.pathname ?? "";
    try {
      await (req.method === "POST" ? post(path, req, res) : get(path, res));
    } catch (error) {
      console.error(`${req.method} ${path} failed:`, error);
      res.writeHead(500).end();
    }
  });
}

function fakeViewer(name: unknown) {
  return { id: String(name).toLowerCase(), name: String(name) };
}

function fakeRedemption(viewer: unknown, cost: number): Redemption {
  return { id: randomUUID(), viewer: fakeViewer(viewer), cost };
}

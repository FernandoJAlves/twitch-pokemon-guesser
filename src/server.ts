import { createReadStream } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { json } from "node:stream/consumers";

export interface Redemption {
  viewer: string;
  reward: string;
}

const pages = new Map([
  ["/", "dev.html"],
  ["/overlay", "overlay.html"],
]);

export function createGameServer(): Server {
  // Each open overlay holds one response open, so the server can push events to it.
  const overlays = new Set<ServerResponse>();

  function onRedemption(redemption: Redemption) {
    for (const overlay of overlays) {
      overlay.write(`data: ${JSON.stringify(redemption)}\n\n`);
    }
  }

  return createServer(async (req, res) => {
    const path = URL.parse(req.url ?? "", "http://localhost")?.pathname ?? "";
    const page = pages.get(path);

    if (req.method === "GET" && page) {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      createReadStream(new URL(`../public/${page}`, import.meta.url)).pipe(res);
    } else if (req.method === "GET" && path === "/events") {
      res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
      res.flushHeaders();
      overlays.add(res);
      res.on("close", () => overlays.delete(res));
    } else if (req.method === "POST" && path === "/fake-redemption") {
      const redemption = await readRedemption(req);
      if (redemption) onRedemption(redemption);
      res.writeHead(redemption ? 204 : 400).end();
    } else {
      res.writeHead(404).end();
    }
  });
}

async function readRedemption(req: IncomingMessage): Promise<Redemption | null> {
  const body = (await json(req).catch(() => null)) as Partial<Redemption> | null;
  if (typeof body?.viewer !== "string" || typeof body.reward !== "string") return null;
  return { viewer: body.viewer, reward: body.reward };
}

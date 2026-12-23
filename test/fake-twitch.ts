import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { Duplex } from "node:stream";
import { text } from "node:stream/consumers";
import type { Viewer } from "../src/card-guesser.ts";

interface Reward {
  id: string;
  title: string;
  cost: number;
  is_enabled: boolean;
  is_paused: boolean;
  should_redemptions_skip_request_queue: boolean;
  broadcaster_name: string;
}

interface FakeRedemption {
  id: string;
  user_id: string;
  user_name: string;
  reward: { id: string; title: string; cost: number };
  status: "UNFULFILLED" | "CANCELED" | "FULFILLED";
}

/** What Twitch answers when something is wrong. */
export class No extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** Behaves like Twitch's documentation says, so the tests need no internet and no account. */
export class FakeTwitch {
  clientId = "the-game";
  channel = { id: "77", name: "Erika" };
  hasChannelPoints = true;
  /** While true, nothing reaches Twitch. */
  offline = false;
  /** How long a live connection can be silent, in seconds. */
  keepalive = 10;

  rewards: Reward[] = [];
  redemptions: FakeRedemption[] = [];
  renewals = 0;
  subscriptions = 0;
  /** Runs when a request arrives, such as "POST /oauth2/token", to make something happen at that moment. */
  onRequest = (_request: string): unknown => null;

  #code: { device: string; user: string; approved: boolean } | null = null;
  #tokens = { access: "", refresh: "" };
  #othersRewards = new Set<string>();
  #connections = new Map<string, { socket: Duplex; types: Set<string> }>();
  #server = createServer((req, res) => void this.#respond(req, res));

  async open() {
    this.#server.on("upgrade", (req, socket) => this.#welcome(req, socket));
    this.#server.listen(0, "127.0.0.1");
    await once(this.#server, "listening");
  }

  close() {
    this.dropConnections();
    this.#server.closeAllConnections();
    this.#server.close();
  }

  get addresses() {
    const { port } = this.#server.address() as AddressInfo;
    const host = `127.0.0.1:${port}`;
    return { login: `http://${host}/oauth2`, api: `http://${host}/helix`, events: `ws://${host}/ws` };
  }

  // What people do on Twitch.

  approveCode() {
    this.#code!.approved = true;
  }

  expireCode() {
    this.#code = null;
  }

  /** What happens after four hours. The login can still be renewed. */
  expireLogin() {
    this.#tokens.access = "";
  }

  /** What happens when the streamer removes the game from the connections in their Twitch settings. */
  endLogin() {
    this.#tokens = { access: "", refresh: "" };
    for (const { socket, types } of this.#connections.values()) {
      for (const type of types) {
        socket.write(frame("revocation", { subscription: { type, status: "authorization_revoked" } }));
      }
      types.clear();
    }
  }

  get loginWorks() {
    return this.#tokens.access !== "";
  }

  reward(title: string) {
    const reward = this.rewards.find((reward) => reward.title === title);
    if (!reward) throw new Error(`There is no reward called ${title}`);
    return reward;
  }

  canRedeem(title: string) {
    const { is_enabled, is_paused } = this.reward(title);
    return is_enabled && !is_paused;
  }

  /** `late` is for a viewer who clicked just before the reward was paused. */
  redeem(title: string, viewer: Viewer, { late = false } = {}) {
    if (!late && !this.canRedeem(title)) throw new Error(`Twitch doesn't let viewers redeem ${title} now`);
    const { id, cost, should_redemptions_skip_request_queue } = this.reward(title);
    const redemption: FakeRedemption = {
      id: randomUUID(),
      user_id: viewer.id,
      user_name: viewer.name,
      reward: { id, title, cost },
      status: should_redemptions_skip_request_queue ? "FULFILLED" : "UNFULFILLED",
    };
    this.redemptions.push(redemption);
    this.announce(redemption);
    return redemption;
  }

  announce(redemption: FakeRedemption) {
    const event = { ...redemption, status: redemption.status.toLowerCase() };
    this.#send("channel.channel_points_custom_reward_redemption.add", event);
  }

  say(viewer: Viewer, message: string) {
    this.#send("channel.chat.message", {
      broadcaster_user_id: this.channel.id,
      chatter_user_id: viewer.id,
      chatter_user_login: viewer.name.toLowerCase(),
      chatter_user_name: viewer.name,
      message: { text: message, fragments: [] },
    });
  }

  addOthersReward(title: string) {
    this.#othersRewards.add(this.#addReward({ title, cost: 5 }).id);
  }

  // What happens to live connections.

  get connections() {
    return this.#connections.size;
  }

  dropConnections() {
    for (const { socket } of this.#connections.values()) socket.destroy();
    this.#connections.clear();
  }

  moveConnections() {
    for (const [id, { socket }] of this.#connections) {
      socket.write(frame("session_reconnect", { session: { id, reconnect_url: `${this.addresses.events}?from=${id}` } }));
    }
  }

  /** Something the game can't have expected. */
  sendNonsense() {
    this.#send("channel.chat.message", {});
  }

  #send(type: string, event: object) {
    for (const { socket, types } of this.#connections.values()) {
      if (types.has(type)) socket.write(frame("notification", { event }, { subscription_type: type }));
    }
  }

  #welcome(req: IncomingMessage, socket: Duplex) {
    socket.on("error", () => {});
    if (this.offline) return socket.destroy();
    this.onRequest("GET /ws");
    const id = randomUUID();
    const from = new URL(req.url!, "http://localhost").searchParams.get("from");
    const types = this.#connections.get(from ?? "")?.types ?? new Set<string>();
    this.#connections.set(id, { socket, types });
    socket.on("close", () => this.#connections.delete(id));
    // The game only ever writes to say goodbye.
    socket.on("data", () => socket.end());

    const guid = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
    const accept = createHash("sha1").update(req.headers["sec-websocket-key"] + guid);
    socket.write(
      "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n" +
        `Sec-WebSocket-Accept: ${accept.digest("base64")}\r\n\r\n`,
    );
    const session = { id, status: "connected", keepalive_timeout_seconds: this.keepalive, reconnect_url: null };
    socket.write(frame("session_welcome", { session }));
  }

  async #respond(req: IncomingMessage, res: ServerResponse) {
    if (this.offline) return req.socket.destroy();
    const { pathname, searchParams } = new URL(req.url!, "http://localhost");
    const body = await text(req);
    let status = 200;
    let answer: unknown;
    try {
      await this.onRequest(`${req.method} ${pathname}`);
      if (this.offline) return req.socket.destroy();
      answer = pathname.startsWith("/oauth2/")
        ? this.#loginRequest(pathname.slice(7), new URLSearchParams(body), req)
        : this.#apiRequest(`${req.method} ${pathname.slice(6)}`, searchParams, body ? JSON.parse(body) : null, req);
    } catch (error) {
      if (!(error instanceof No)) throw error;
      status = error.status;
      answer = { status, message: error.message };
    }
    res.writeHead(status, { "Content-Type": "application/json" }).end(answer && JSON.stringify(answer));
  }

  #loginRequest(path: string, fields: URLSearchParams, req: IncomingMessage) {
    if (path === "/validate") {
      this.#checkToken(req, "OAuth");
      return { client_id: this.clientId, login: this.channel.name.toLowerCase(), user_id: this.channel.id };
    }
    if (fields.get("client_id") !== this.clientId) throw new No(400, "invalid client");
    if (path === "/revoke") {
      if (fields.get("token") !== this.#tokens.access) throw new No(400, "Invalid token");
      this.endLogin();
      return null;
    }
    if (path === "/device") {
      const user = randomUUID().slice(0, 8).toUpperCase();
      this.#code = { device: randomUUID(), user, approved: false };
      const link = `https://www.twitch.tv/activate?device-code=${user}`;
      return { device_code: this.#code.device, user_code: user, verification_uri: link, interval: 0.01, expires_in: 1800 };
    }
    if (path !== "/token") throw new No(404, "Not Found");
    if (fields.get("grant_type") === "refresh_token") {
      if (!this.#tokens.refresh || fields.get("refresh_token") !== this.#tokens.refresh) {
        throw new No(400, "Invalid refresh token");
      }
      this.renewals++;
    } else {
      if (fields.get("grant_type") !== "urn:ietf:params:oauth:grant-type:device_code") throw new No(400, "invalid grant");
      if (!this.#code || fields.get("device_code") !== this.#code.device) throw new No(400, "invalid device code");
      if (!this.#code.approved) throw new No(400, "authorization_pending");
      this.#code = null;
    }
    this.#tokens = { access: randomUUID(), refresh: randomUUID() };
    return { access_token: this.#tokens.access, refresh_token: this.#tokens.refresh, expires_in: 14_400 };
  }

  #checkToken(req: IncomingMessage, scheme: string) {
    const works = this.#tokens.access && req.headers.authorization === `${scheme} ${this.#tokens.access}`;
    if (!works) throw new No(401, "Invalid OAuth token");
  }

  #apiRequest(request: string, query: URLSearchParams, body: any, req: IncomingMessage) {
    this.#checkToken(req, "Bearer");
    if (req.headers["client-id"] !== this.clientId) throw new No(401, "Client ID and OAuth token do not match");
    if (request === "POST /eventsub/subscriptions") return this.#subscribe(body);

    if (query.get("broadcaster_id") !== this.channel.id) throw new No(401, "The ID must match the token's user");
    if (!this.hasChannelPoints) throw new No(403, "The broadcaster is not a partner or affiliate");
    switch (request) {
      case "GET /channel_points/custom_rewards": {
        const own = query.get("only_manageable_rewards") === "true";
        return { data: this.rewards.filter(({ id }) => !own || !this.#othersRewards.has(id)) };
      }
      case "POST /channel_points/custom_rewards": {
        const taken = this.rewards.some(({ title }) => title.toLowerCase() === body.title.toLowerCase());
        if (taken) throw new No(400, "CREATE_CUSTOM_REWARD_DUPLICATE_REWARD");
        // Twitch's documentation doesn't list this one for new rewards.
        if ("is_paused" in body) throw new No(400, "A new reward can't be paused");
        return { data: [this.#addReward(body)] };
      }
      case "PATCH /channel_points/custom_rewards":
        return { data: [Object.assign(this.#ownReward(query.get("id")), body)] };
      case "GET /channel_points/custom_rewards/redemptions": {
        const { id } = this.#ownReward(query.get("reward_id"));
        const size = Number(query.get("first") ?? 20);
        if (size > 50) throw new No(400, "The maximum page size is 50");
        const all = this.redemptions.filter(({ reward, status }) => reward.id === id && status === query.get("status"));
        const start = Number(query.get("after") ?? 0);
        const data = all.slice(start, start + size);
        // There's a cursor on every page that isn't empty, even on the last one.
        return { data, pagination: data.length > 0 ? { cursor: String(start + size) } : {} };
      }
      case "PATCH /channel_points/custom_rewards/redemptions": {
        const { id } = this.#ownReward(query.get("reward_id"));
        const ids = query.getAll("id");
        if (ids.length > 50) throw new No(400, "The maximum number of ids is 50");
        if (!["CANCELED", "FULFILLED"].includes(body.status)) throw new No(400, "Invalid status");
        const waiting = this.redemptions.filter(
          (redemption) =>
            ids.includes(redemption.id) && redemption.reward.id === id && redemption.status === "UNFULFILLED",
        );
        if (waiting.length === 0) throw new No(404, "None of the redemptions were found");
        for (const redemption of waiting) redemption.status = body.status;
        return { data: waiting };
      }
      default:
        throw new No(404, "Not Found");
    }
  }

  #subscribe({ type, version, condition, transport }: any) {
    const connection = this.#connections.get(transport.session_id);
    if (transport.method !== "websocket" || !connection) throw new No(400, "The session doesn't exist");
    if (version !== "1" || condition.broadcaster_user_id !== this.channel.id) throw new No(400, "Invalid condition");
    if (type === "channel.chat.message" && condition.user_id !== this.channel.id) throw new No(403, "Not authorized");
    if (connection.types.has(type)) throw new No(409, "Subscription already exists");
    connection.types.add(type);
    this.subscriptions++;
    return { data: [{ id: randomUUID(), status: "enabled", type }] };
  }

  #addReward(fields: Partial<Reward>) {
    const reward = {
      id: randomUUID(),
      title: "",
      cost: 1,
      is_enabled: true,
      is_paused: false,
      should_redemptions_skip_request_queue: false,
      broadcaster_name: this.channel.name,
      ...fields,
    };
    this.rewards.push(reward);
    return reward;
  }

  #ownReward(id: string | null) {
    const reward = this.rewards.find((reward) => reward.id === id);
    if (!reward) throw new No(404, "The custom reward was not found");
    if (this.#othersRewards.has(reward.id)) throw new No(403, "The reward was created by another app");
    return reward;
  }
}

/** One text message from a server, the way WebSockets wrap it. */
function frame(type: string, payload: object, more: object = {}) {
  const metadata = { message_id: randomUUID(), message_type: type, ...more };
  const data = Buffer.from(JSON.stringify({ metadata, payload }));
  const size = data.length < 126 ? [data.length] : [126, data.length >> 8, data.length & 255];
  return Buffer.concat([Buffer.from([0x81, ...size]), data]);
}

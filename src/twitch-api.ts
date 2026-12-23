// The game asks for two permissions only: managing its own rewards, and reading chat.
const scopes = "channel:manage:redemptions user:read:chat";

export const twitchAddresses = {
  login: "https://id.twitch.tv/oauth2",
  api: "https://api.twitch.tv/helix",
  events: "wss://eventsub.wss.twitch.tv/ws",
};

export interface Login {
  userId: string;
  accessToken: string;
  refreshToken: string;
}

/** The streamer approves this code on Twitch, on any device. */
export interface LoginCode {
  device_code: string;
  user_code: string;
  verification_uri: string;
  /** Seconds to leave between two checks. */
  interval: number;
}

export interface Reward {
  id: string;
  title: string;
  broadcaster_name: string;
}

export interface RewardFields {
  cost: number;
  is_enabled: boolean;
  is_paused: boolean;
  should_redemptions_skip_request_queue: boolean;
}

/** Twitch describes redemptions the same way in live events and in the list of waiting ones. */
export interface TwitchRedemption {
  id: string;
  user_id: string;
  user_name: string;
  reward: { id: string; cost: number };
}

/** Whether the viewer gets the points back or they are spent for good. */
export type Answer = "CANCELED" | "FULFILLED";

/** Twitch understood the request and said no, so sending it again won't help. */
export class Refusal extends Error {
  status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** The requests this game sends to Twitch, for the channel that's logged in. */
export class TwitchApi {
  #clientId: string;
  #addresses: typeof twitchAddresses;
  #login: Login | null;
  #onLogin: (login: Login | null) => void;
  #renewal: Promise<void> | null = null;

  /** `onLogin` gets every new login, or null when Twitch no longer accepts the old one. */
  constructor(
    clientId: string,
    addresses: typeof twitchAddresses,
    login: Login | null,
    onLogin: (login: Login | null) => void,
  ) {
    this.#clientId = clientId;
    this.#addresses = addresses;
    this.#login = login;
    this.#onLogin = onLogin;
  }

  get userId() {
    return this.#login?.userId ?? null;
  }

  requestCode(): Promise<LoginCode> {
    return this.#requestLogin("/device", { scopes });
  }

  /** Logs in if the streamer has approved the code by now, unless `signal` says it was canceled. */
  async useCode({ device_code }: LoginCode, signal: AbortSignal): Promise<boolean> {
    let tokens;
    try {
      const grant_type = "urn:ietf:params:oauth:grant-type:device_code";
      tokens = await this.#requestLogin("/token", { grant_type, device_code, scopes });
    } catch (error) {
      if (error instanceof Refusal && error.message === "authorization_pending") return false;
      throw error;
    }
    const headers = { Authorization: `OAuth ${tokens.access_token}` };
    const timeout = AbortSignal.timeout(60_000);
    const { user_id } = await read(await fetch(`${this.#addresses.login}/validate`, { headers, signal: timeout }));
    signal.throwIfAborted();
    this.#setLogin({ userId: user_id, accessToken: tokens.access_token, refreshToken: tokens.refresh_token });
    return true;
  }

  /** Makes the login useless, also for anyone who might have copied it. */
  async logOut() {
    const token = this.#login?.accessToken;
    this.#login = null;
    if (token) await this.#requestLogin("/revoke", { token });
  }

  /** Twitch wants every app to do this when it starts and then every hour. */
  async checkLogin() {
    await this.#request("GET", `${this.#addresses.login}/validate`, undefined, "OAuth");
  }

  /** The rewards this game created. Twitch doesn't let it touch any others. */
  async rewards(): Promise<Reward[]> {
    const { data } = await this.#channelPoints("GET", "", { only_manageable_rewards: "true" });
    return data;
  }

  /** The new reward is hidden until it's updated. */
  async createReward(title: string, cost: number): Promise<Reward> {
    const fields = { title, cost, is_enabled: false, should_redemptions_skip_request_queue: false };
    try {
      const { data } = await this.#channelPoints("POST", "", {}, fields);
      return data[0];
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      // Twitch's reason alone doesn't say which reward it's about.
      throw new Refusal(error.status, `the reward "${title}" can't be created (${error.message})`);
    }
  }

  async updateReward(id: string, fields: RewardFields) {
    await this.#channelPoints("PATCH", "", { id }, fields);
  }

  /** Redemptions that weren't refunded or completed yet, oldest first. */
  async waitingRedemptions(rewardId: string): Promise<TwitchRedemption[]> {
    const waiting: TwitchRedemption[] = [];
    let after = "";
    do {
      const query = { reward_id: rewardId, status: "UNFULFILLED", first: "50", ...(after && { after }) };
      const { data, pagination } = await this.#channelPoints("GET", "/redemptions", query);
      waiting.push(...data);
      after = pagination?.cursor;
    } while (after);
    return waiting;
  }

  /** Takes up to 50 redemptions of one reward. */
  async answerRedemptions(rewardId: string, ids: string[], status: Answer) {
    await this.#channelPoints("PATCH", "/redemptions", { reward_id: rewardId, id: ids }, { status });
  }

  /** Has Twitch send every redemption and chat message to an open live connection. */
  async subscribe(session: string) {
    const transport = { method: "websocket", session_id: session };
    const channel = { broadcaster_user_id: this.userId };
    const reader = { ...channel, user_id: this.userId };
    const address = `${this.#addresses.api}/eventsub/subscriptions`;
    await Promise.all(
      [
        { type: "channel.channel_points_custom_reward_redemption.add", condition: channel },
        { type: "channel.chat.message", condition: reader },
      ].map((event) => this.#request("POST", address, { ...event, version: "1", transport })),
    );
  }

  #channelPoints(method: string, path: string, query: Record<string, string | string[]>, body?: object) {
    const url = new URL(`${this.#addresses.api}/channel_points/custom_rewards${path}`);
    url.searchParams.set("broadcaster_id", String(this.userId));
    for (const [name, values] of Object.entries(query)) {
      for (const value of [values].flat()) url.searchParams.append(name, value);
    }
    return this.#request(method, url, body);
  }

  async #request(method: string, url: string | URL, body?: object, scheme = "Bearer") {
    const send = () => {
      if (!this.#login) throw new Refusal(401, "Not logged in");
      const headers = {
        Authorization: `${scheme} ${this.#login.accessToken}`,
        "Client-Id": this.#clientId,
        "Content-Type": "application/json",
      };
      const signal = AbortSignal.timeout(10_000);
      return fetch(url, { method, headers, body: body && JSON.stringify(body), signal });
    };
    const login = this.#login;
    let response = await send();
    if (response.status === 401) {
      // Another request may have renewed it in the meantime.
      if (this.#login === login) await this.#renew();
      response = await send();
    }
    return read(response);
  }

  /** A login lasts four hours. Each renewal works only once, so requests that need one share it. */
  #renew() {
    this.#renewal ??= this.#renewNow().finally(() => {
      this.#renewal = null;
    });
    return this.#renewal;
  }

  async #renewNow() {
    const old = this.#login;
    if (!old) return;
    let renewed: Login | null = null;
    try {
      const fields = { grant_type: "refresh_token", refresh_token: old.refreshToken };
      const tokens = await this.#requestLogin("/token", fields);
      renewed = { userId: old.userId, accessToken: tokens.access_token, refreshToken: tokens.refresh_token };
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
    }
    // If the streamer logged out in the meantime, it stays that way.
    if (this.#login === old) this.#setLogin(renewed);
  }

  #setLogin(login: Login | null) {
    this.#login = login;
    this.#onLogin(login);
  }

  async #requestLogin(path: string, fields: Record<string, string>) {
    const body = new URLSearchParams({ client_id: this.#clientId, ...fields });
    // Extra patient, because a renewal whose answer gets lost means logging in again.
    const signal = AbortSignal.timeout(60_000);
    return read(await fetch(this.#addresses.login + path, { method: "POST", body, signal }));
  }
}

async function read(response: Response) {
  const text = await response.text();
  if (response.status >= 500 || response.status === 429) throw new Error(`Twitch answered ${response.status}`);
  const answer = text ? JSON.parse(text) : null;
  if (!response.ok) throw new Refusal(response.status, answer?.message ?? response.statusText);
  return answer;
}

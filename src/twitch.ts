import { EventEmitter } from "node:events";
import { setTimeout as sleep } from "node:timers/promises";
import type { CardGuesser, Redemption } from "./card-guesser.ts";
import { loadSaved, writeSaved } from "./saved.ts";
import type { Settings } from "./settings.ts";
import {
  type Answer,
  type Login,
  type LoginCode,
  Refusal,
  type RewardFields,
  TwitchApi,
  twitchAddresses,
  type TwitchRedemption,
} from "./twitch-api.ts";
import { listen } from "./twitch-events.ts";

const rewardNames = ["unlock", "start"] as const;
type RewardIds = Record<(typeof rewardNames)[number], string>;

export type TwitchState =
  | { stage: "off"; problem: string | null }
  | { stage: "code"; code: string; link: string }
  | { stage: "connecting"; problem: string | null }
  | { stage: "on"; channel: string };

interface SavedTwitch {
  login: Login | null;
  /** The rewards on each channel, by id because the streamer can rename them on Twitch. */
  rewards: Record<string, RewardIds>;
}

/** Lets the viewers of one Twitch channel play, with its Channel Points and its chat. */
export class Twitch extends EventEmitter<{ change: [] }> {
  #game: CardGuesser;
  #settings: Settings;
  #file: URL;
  #saved: SavedTwitch;
  #addresses: typeof twitchAddresses;
  #api: TwitchApi;
  #retryAfter: number;

  #state: TwitchState = { stage: "off", problem: null };
  /** Ends the login or the connection that's going on. */
  #session = new AbortController();
  /** Null until they were found on the channel, or created. */
  #rewards: RewardIds | null = null;
  /** Whether viewers can use the rewards. They're hidden while the game wouldn't notice. */
  #open = false;
  /** Every redemption so far, with its reward. Twitch can mention one more than once. */
  #redeemed = new Map<string, string>();
  /** What the game decided about redemptions, until Twitch has heard. */
  #answers = new Map<string, Answer>();
  /** What Twitch has heard about each reward. */
  #told = new Map<string, string>();
  #telling = Promise.resolve();

  /** `file` keeps the login. Whoever has it can manage the rewards and read the chat. */
  constructor(
    game: CardGuesser,
    settings: Settings,
    file: URL,
    { addresses = twitchAddresses, retrySeconds = 5 } = {},
  ) {
    super();
    this.#game = game;
    this.#settings = settings;
    this.#file = file;
    this.#saved = loadSaved(file, { login: null, rewards: {} });
    this.#addresses = addresses;
    this.#retryAfter = retrySeconds * 1000;
    this.#api = new TwitchApi(settings.twitchClientId, addresses, this.#saved.login, (login) => {
      if (login) this.#save({ login });
      else this.#forget("Twitch ended the login. Please connect again");
    });
    game.on("change", () => this.#tell());
    game.on("refund", (redemption) => this.#answer(redemption, "CANCELED"));
    game.on("complete", (redemption) => this.#answer(redemption, "FULFILLED"));
  }

  get state() {
    return this.#state;
  }

  get loggedIn() {
    return this.#api.userId !== null;
  }

  /** Shows a code, and connects once the streamer has approved it on Twitch. */
  async logIn() {
    if (this.#state.stage !== "off") return;
    const { signal } = (this.#session = new AbortController());
    this.#show({ stage: "connecting", problem: null });
    let code: LoginCode | undefined;
    try {
      code = await this.#api.requestCode();
      signal.throwIfAborted();
      this.#show({ stage: "code", code: code.user_code, link: code.verification_uri });
      await this.#approval(code, signal);
    } catch (error) {
      if (signal.aborted) return;
      const expired = code && error instanceof Refusal;
      this.#show({ stage: "off", problem: expired ? "The code has expired. Please try again" : explain(error) });
      return;
    }
    await this.connect();
  }

  async #approval(code: LoginCode, signal: AbortSignal) {
    for (;;) {
      await sleep(code.interval * 1000, undefined, { signal });
      try {
        if (await this.#api.useCode(code, signal)) return;
      } catch (error) {
        // Without internet for a moment, the code still works afterwards.
        if (error instanceof Refusal) throw error;
      }
    }
  }

  /** Connects if there is a login, and reconnects for as long as there is. */
  async connect() {
    if (!this.loggedIn) return;
    const { signal } = (this.#session = new AbortController());
    this.#show({ stage: "connecting", problem: null });
    while (!signal.aborted) {
      try {
        await this.#stayConnected(signal);
      } catch (error) {
        if (signal.aborted) return;
        // Only the message: the details can include this computer's address, and this may be visible on stream.
        console.error(`Twitch: ${error}`);
        this.#show({ stage: "connecting", problem: explain(error) });
        await sleep(this.#retryAfter, undefined, { signal }).catch(() => {});
      }
    }
  }

  /** Never finishes: it fails when the connection is lost. */
  async #stayConnected(signal: AbortSignal) {
    const channel = await this.#findRewards(signal);
    const connection = new AbortController();
    const ended = AbortSignal.any([signal, connection.signal]);

    const onSession = async (session: string) => {
      await this.#api.subscribe(session);
      await this.#catchUp();
      ended.throwIfAborted();
      this.#open = true;
      this.#show({ stage: "on", channel });
      this.#tell();
    };
    const onEvent = (type: string, event: any) => {
      if (type === "channel.chat.message") {
        this.#game.chat({ id: event.chatter_user_id, name: event.chatter_user_name }, event.message.text);
      } else {
        this.#redeem(event);
      }
    };
    try {
      await Promise.race([
        listen(this.#addresses.events, ended, { onSession, onEvent }),
        this.#keepCheckingLogin(ended),
      ]);
    } finally {
      connection.abort();
    }
  }

  async #keepCheckingLogin(signal: AbortSignal): Promise<never> {
    for (;;) {
      // Any request can discover that the login has ended, so the answer doesn't matter here.
      await this.#api.checkLogin().catch(() => {});
      await sleep(60 * 60 * 1000, undefined, { signal });
    }
  }

  /** Finds the game's rewards on the channel, creates the missing ones and returns the channel's name. */
  async #findRewards(signal: AbortSignal) {
    const user = this.#api.userId!;
    const existing = await this.#api.rewards();
    const { unlockTitle, unlockPrice, startTitle, startPrice } = this.#settings;
    const find = async (name: keyof RewardIds, title: string, price: number) =>
      existing.find(({ id }) => id === this.#saved.rewards[user]?.[name]) ??
      existing.find((reward) => reward.title === title) ??
      (await this.#api.createReward(title, price));
    const unlock = await find("unlock", unlockTitle, unlockPrice);
    const start = await find("start", startTitle, startPrice);
    signal.throwIfAborted();

    this.#rewards = { unlock: unlock.id, start: start.id };
    this.#save({ rewards: { ...this.#saved.rewards, [user]: this.#rewards } });
    this.#told.clear();
    return unlock.broadcaster_name;
  }

  /** What a reward should be like right now. */
  #rewardFields(name: keyof RewardIds): RewardFields {
    const { canUnlock, canStart, state } = this.#game;
    const unlock = name === "unlock";
    return {
      cost: unlock ? this.#settings.unlockPrice : this.#settings.startPrice,
      is_enabled: this.#open && (unlock || state.viewersCanStart),
      is_paused: !(unlock ? canUnlock : canStart),
      // Twitch can't refund redemptions that skip the queue.
      should_redemptions_skip_request_queue: false,
    };
  }

  /** Twitch doesn't repeat what was missed, so this asks for the redemptions that are still waiting. */
  async #catchUp() {
    for (const reward of Object.values(this.#rewards!)) {
      for (const redemption of await this.#api.waitingRedemptions(reward)) this.#redeem(redemption);
    }
  }

  #redeem({ id, user_id, user_name, reward }: TwitchRedemption) {
    const name = rewardNames.find((name) => this.#rewards?.[name] === reward.id);
    if (!name || this.#redeemed.has(id)) return;
    this.#redeemed.set(id, reward.id);
    const redemption = { id, viewer: { id: user_id, name: user_name }, cost: reward.cost };
    // While the rewards are hidden, this can only be left over from a game that was cut off.
    if (!this.#open) this.#answer(redemption, "CANCELED");
    else if (name === "unlock") this.#game.redeemUnlock(redemption);
    else this.#game.redeemStart(redemption);
  }

  #answer({ id }: Redemption, answer: Answer) {
    // Redemptions by the test page's fake viewers don't exist on Twitch.
    if (!this.#redeemed.has(id)) return;
    this.#answers.set(id, answer);
    this.#tell();
  }

  /** Passes on whatever Twitch hasn't heard yet. Finishes when it knows everything. */
  #tell() {
    this.#telling = this.#telling.then(() => this.#tellEverything());
    return this.#telling;
  }

  async #tellEverything() {
    // Without a login, everything waits for the next one.
    while (this.loggedIn) {
      // Rewards go first, so nobody can spend points on one that should be gone.
      const news = this.#nextReward() ?? this.#nextAnswer();
      if (!news) return;
      try {
        await news.send();
      } catch (error) {
        // Neither a lost connection nor an ended login is a reason to forget a refund.
        if (!(error instanceof Refusal) || error.status === 401) {
          await sleep(this.#retryAfter, undefined, { ref: false });
          continue;
        }
        // 404 means somebody was faster, such as the streamer in Twitch's own list of redemptions.
        if (error.status !== 404) console.error("Twitch said no:", error.message);
      }
      news.done();
    }
  }

  #nextAnswer() {
    const [first] = this.#answers;
    if (!first) return null;
    const answer = first[1];
    const reward = this.#redeemed.get(first[0])!;
    const ids = [...this.#answers]
      .filter(([id, other]) => other === answer && this.#redeemed.get(id) === reward)
      .map(([id]) => id)
      .slice(0, 50);
    return {
      send: () => this.#api.answerRedemptions(reward, ids, answer),
      done: () => ids.forEach((id) => this.#answers.delete(id)),
    };
  }

  #nextReward() {
    if (!this.#rewards) return null;
    for (const name of rewardNames) {
      const id = this.#rewards[name];
      const fields = this.#rewardFields(name);
      const text = JSON.stringify(fields);
      if (this.#told.get(id) === text) continue;
      return {
        send: () => this.#api.updateReward(id, fields),
        done: () => this.#told.set(id, text),
      };
    }
    return null;
  }

  /** Disconnects, hides the rewards and gives back the points that are in play. */
  async close() {
    this.#session.abort();
    if (!this.#rewards) return;
    this.#open = false;
    this.#game.stop();
    // Windows gives a closing program about five seconds.
    await Promise.race([this.#tell(), sleep(4000, undefined, { ref: false })]);
  }

  /** Also cancels a login that wasn't approved yet. */
  async logOut() {
    if (this.#state.stage === "off") return;
    await this.close();
    const loggedOut = this.#api.logOut();
    this.#forget(null);
    await loggedOut.catch(() => {});
  }

  #forget(problem: string | null) {
    this.#session.abort();
    this.#rewards = null;
    this.#open = false;
    this.#save({ login: null });
    this.#show({ stage: "off", problem });
  }

  #save(changes: Partial<SavedTwitch>) {
    Object.assign(this.#saved, changes);
    try {
      writeSaved(this.#file, this.#saved);
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException;
      console.error(`The Twitch login couldn't be saved (${code}), so it's needed again next time.`);
    }
  }

  #show(state: TwitchState) {
    this.#state = state;
    this.emit("change");
  }
}

function explain(error: unknown) {
  if (!(error instanceof Refusal)) return "Can't reach Twitch";
  // Only Twitch's Affiliates and Partners have them.
  if (error.message.includes("affiliate")) return "This channel doesn't have Channel Points";
  return `Twitch said no: ${error.message}`;
}

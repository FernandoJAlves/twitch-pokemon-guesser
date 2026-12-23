import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock, test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { CardGuesser, type Viewer } from "../src/card-guesser.ts";
import { writeSaved } from "../src/saved.ts";
import { type Settings, settings } from "../src/settings.ts";
import { Twitch } from "../src/twitch.ts";
import { FakeTwitch, No } from "./fake-twitch.ts";

const misty: Viewer = { id: "1", name: "Misty" };
const brock: Viewer = { id: "2", name: "Brock" };
const { unlockTitle, startTitle, unlockPrice, startPrice } = settings;

// Problems with the connection are normal here.
mock.method(console, "error", () => {});

async function until(condition: () => unknown, what = String(condition)) {
  for (let tries = 0; !condition(); tries++) {
    assert.ok(tries < 1000, `This never happened: ${what}`);
    await sleep(3);
  }
}

/** Long enough for anything that shouldn't happen to happen. */
const aMoment = () => sleep(60);

async function setUp(t: TestContext, changes: Partial<Settings> = {}, fileName = "twitch.json") {
  const fake = new FakeTwitch();
  await fake.open();
  const folder = pathToFileURL(`${await mkdtemp(join(tmpdir(), "twitch-"))}/`);
  const file = new URL(fileName, folder);
  const opened: Twitch[] = [];
  t.after(async () => {
    fake.offline = false;
    await Promise.all(opened.map((twitch) => twitch.close()));
    fake.close();
    await rm(folder, { recursive: true });
  });

  /** Opens the game, like starting the program does. */
  function open() {
    const quick = { solvedSeconds: 0.01, finalScoresSeconds: 0.01, breakMinutes: 0, cardsPerGame: 1 };
    const options = { ...settings, ...quick, twitchClientId: fake.clientId, ...changes };
    const cards = [{ name: "Pikachu", file: "a1.webp", nameAlsoAt: [] }];
    const game = new CardGuesser(cards, options, { viewersCanStart: true, scores: [] });
    const twitch = new Twitch(game, options, file, { addresses: fake.addresses, retrySeconds: 0.02 });
    opened.push(twitch);
    void twitch.connect();
    return { game, twitch };
  }

  async function logIn(twitch: Twitch) {
    void twitch.logIn();
    await until(() => twitch.state.stage === "code");
    fake.approveCode();
    await until(() => twitch.state.stage === "on");
  }

  const saved = async () => JSON.parse(await readFile(file, "utf8"));
  return { fake, open, logIn, saved, folder, file };
}

/** Opens the game with a login, and waits until viewers can use the rewards. */
async function setUpConnected(t: TestContext, changes: Partial<Settings> = {}) {
  const tools = await setUp(t, changes);
  const { game, twitch } = tools.open();
  await tools.logIn(twitch);
  await until(() => tools.fake.canRedeem(startTitle));
  return { ...tools, game, twitch };
}

function openSquares(game: CardGuesser) {
  const { screen } = game.state;
  return screen.stage === "guessing" ? screen.card.open.length : null;
}

test("the streamer approves a code once, and the game connects by itself from then on", async (t) => {
  const { fake, open, saved } = await setUp(t);
  const { twitch } = open();
  assert.deepEqual(twitch.state, { stage: "off", problem: null });

  void twitch.logIn();
  await until(() => twitch.state.stage === "code");
  const { state } = twitch;
  assert.ok(state.stage === "code");
  assert.equal(state.link, `https://www.twitch.tv/activate?device-code=${state.code}`);
  await aMoment();
  assert.equal(twitch.state.stage, "code", "it waits for as long as the streamer needs");
  assert.equal(twitch.loggedIn, false);

  fake.approveCode();
  await until(() => twitch.state.stage === "on");
  assert.deepEqual(twitch.state, { stage: "on", channel: "Erika" });
  assert.ok((await saved()).login.refreshToken);

  await twitch.close();
  const again = open();
  await until(() => again.twitch.state.stage === "on");
  assert.equal(fake.rewards.length, 2);
});

test("the game creates its two rewards with the right prices", async (t) => {
  const { fake, open, logIn } = await setUp(t);
  fake.onRequest = (request) => {
    if (request === "GET /ws") assert.ok(fake.rewards.every(({ is_enabled }) => !is_enabled), "not usable yet");
  };
  await logIn(open().twitch);
  await until(() => fake.rewards.every(({ is_enabled }) => is_enabled));
  assert.deepEqual(
    fake.rewards.map(({ title, cost, is_enabled }) => ({ title, cost, is_enabled })),
    [
      { title: unlockTitle, cost: unlockPrice, is_enabled: true },
      { title: startTitle, cost: startPrice, is_enabled: true },
    ],
  );
});

test("viewers can play a whole game with their points and the chat", async (t) => {
  const { fake, game } = await setUpConnected(t);
  const start = fake.redeem(startTitle, brock);
  await until(() => fake.canRedeem(unlockTitle));
  const unlocks = [misty, brock, misty].map((viewer) => fake.redeem(unlockTitle, viewer));
  await until(() => openSquares(game) === 4);

  fake.say(brock, "is it a raichu?");
  fake.say(brock, "!raichu");
  await aMoment();
  assert.equal(openSquares(game), 4);
  assert.equal(start.status, "UNFULFILLED");

  fake.say(misty, "!pikachu");
  await until(() => start.status === "FULFILLED");
  assert.deepEqual(
    unlocks.map(({ status }) => status),
    ["CANCELED", "FULFILLED", "CANCELED"],
  );
  assert.deepEqual(game.state.scoreboard, [{ ...misty, points: 1 }]);
});

test("stopping a game gives the points back on Twitch", async (t) => {
  const { fake, game } = await setUpConnected(t);
  const start = fake.redeem(startTitle, brock);
  await until(() => fake.canRedeem(unlockTitle));
  const unlock = fake.redeem(unlockTitle, misty);
  await until(() => openSquares(game) === 2);
  game.stop();
  await until(() => start.status === "CANCELED" && unlock.status === "CANCELED");
});

test("viewers can only use a reward while it does something", async (t) => {
  const changes = { columns: 1, rows: 3, solvedSeconds: 0.15, finalScoresSeconds: 0.15, breakMinutes: 0.0025 };
  const { fake, game } = await setUpConnected(t, changes);
  const usable = (unlock: boolean, start: boolean) =>
    until(() => fake.canRedeem(unlockTitle) === unlock && fake.canRedeem(startTitle) === start, `${unlock} ${start}`);

  await usable(false, true);
  game.start();
  await usable(true, false);
  fake.redeem(unlockTitle, misty);
  await until(() => openSquares(game) === 2);
  fake.redeem(unlockTitle, misty);
  await until(() => openSquares(game) === 3);
  await usable(false, false);
  game.skip();
  await until(() => game.state.screen.stage === "scores");
  await aMoment();
  await usable(false, false);
  await until(() => game.state.screen.stage === "idle");
  assert.equal(fake.canRedeem(startTitle), false, "not during the break");
  await usable(false, true);

  game.allowViewerStarts(false);
  await until(() => !fake.reward(startTitle).is_enabled);
  assert.equal(fake.reward(unlockTitle).is_enabled, true);
  game.allowViewerStarts(true);
  await usable(false, true);
});

test("a viewer who was just too late gets the points back", async (t) => {
  const { fake, game } = await setUpConnected(t);
  const unlock = fake.redeem(unlockTitle, misty, { late: true });
  await until(() => unlock.status === "CANCELED");
  game.start();
  const start = fake.redeem(startTitle, misty, { late: true });
  await until(() => start.status === "CANCELED");
  assert.equal(openSquares(game), 1);
});

test("a redemption counts once, even if Twitch mentions it twice", async (t) => {
  const { fake, game } = await setUpConnected(t);
  game.start();
  await until(() => fake.canRedeem(unlockTitle));
  const unlock = fake.redeem(unlockTitle, misty);
  fake.announce(unlock);
  await until(() => openSquares(game) === 2);
  await aMoment();
  assert.equal(openSquares(game), 2);
});

test("the channel's other rewards are left alone", async (t) => {
  const { fake, game } = await setUpConnected(t);
  fake.addOthersReward("Drink water");
  const first = fake.redeem("Drink water", misty);
  await aMoment();
  assert.equal(game.state.screen.stage, "idle");
  game.start();
  const second = fake.redeem("Drink water", misty);
  await aMoment();
  assert.equal(openSquares(game), 1);
  assert.deepEqual([first.status, second.status], ["UNFULFILLED", "UNFULFILLED"]);
});

test("nothing gets lost when the internet drops out", async (t) => {
  const { fake, game, twitch } = await setUpConnected(t);
  const start = fake.redeem(startTitle, brock);
  await until(() => fake.canRedeem(unlockTitle));
  fake.redeem(unlockTitle, misty);
  await until(() => openSquares(game) === 2);

  fake.offline = true;
  fake.dropConnections();
  await until(() => twitch.state.stage === "connecting" && twitch.state.problem);
  const missed = fake.redeem(unlockTitle, brock);
  await aMoment();
  assert.equal(openSquares(game), 2);
  fake.offline = false;
  await until(() => openSquares(game) === 3 && twitch.state.stage === "on");

  // This time the game decides something that Twitch can't hear yet.
  fake.offline = true;
  fake.dropConnections();
  game.stop();
  await aMoment();
  assert.equal(start.status, "UNFULFILLED");
  fake.offline = false;
  await until(() => fake.redemptions.every(({ status }) => status === "CANCELED"));
  assert.ok(fake.redemptions.includes(missed));
  await until(() => fake.canRedeem(startTitle));
});

test("a refund still arrives when only that request fails", async (t) => {
  const { fake, game, twitch } = await setUpConnected(t);
  game.start();
  await until(() => fake.canRedeem(unlockTitle));
  const unlock = fake.redeem(unlockTitle, misty);
  await until(() => openSquares(game) === 2);
  fake.offline = true;
  game.stop();
  await aMoment();
  fake.offline = false;
  // Next, Twitch itself has a problem.
  let failures = 0;
  fake.onRequest = () => {
    if (failures++ < 3) throw new No(503, "Service Unavailable");
  };
  await until(() => unlock.status === "CANCELED");
  assert.ok(failures > 3);
  assert.equal(twitch.state.stage, "on");
});

test("points left over from a game that was cut off go back when the game opens again", async (t) => {
  const { fake, twitch, open } = await setUpConnected(t);
  await twitch.close();
  // More than fit in one request.
  const left = Array.from({ length: 120 }, () => fake.redeem(unlockTitle, misty, { late: true }));
  left.push(fake.redeem(startTitle, brock, { late: true }));

  const { game } = open();
  await until(() => left.every(({ status }) => status === "CANCELED"));
  assert.equal(game.state.screen.stage, "idle");
});

test("closing the game gives points back and hides the rewards", async (t) => {
  const { fake, game, twitch } = await setUpConnected(t);
  const start = fake.redeem(startTitle, brock);
  await until(() => fake.canRedeem(unlockTitle));
  const unlock = fake.redeem(unlockTitle, misty);
  await until(() => openSquares(game) === 2);
  let hiddenFirst = false;
  fake.onRequest = (request) => {
    if (request === "PATCH /helix/channel_points/custom_rewards/redemptions") {
      hiddenFirst = fake.rewards.every(({ is_enabled }) => !is_enabled);
    }
  };
  await twitch.close();
  assert.ok(hiddenFirst, "nobody can spend more points while others get theirs back");
  assert.equal(start.status, "CANCELED");
  assert.equal(unlock.status, "CANCELED");
  assert.ok(fake.rewards.every(({ is_enabled }) => !is_enabled));
  await until(() => fake.connections === 0);
});

test("the login renews itself once, even when several requests find out at the same time", async (t) => {
  const { fake, twitch, saved } = await setUpConnected(t);
  const before = (await saved()).login;
  let renewals = 0;
  fake.onRequest = async (request) => {
    if (request === "GET /ws") fake.expireLogin();
    if (request !== "POST /oauth2/token") return;
    renewals++;
    // Slow enough for the other requests to find out as well.
    await aMoment();
  };
  const { subscriptions } = fake;
  fake.dropConnections();
  await until(() => fake.subscriptions === subscriptions + 2 && twitch.state.stage === "on");
  await aMoment();
  assert.equal(renewals, 1);
  const after = (await saved()).login;
  assert.notEqual(after.accessToken, before.accessToken);
  assert.notEqual(after.refreshToken, before.refreshToken);
  assert.equal(twitch.state.stage, "on");
});

test("a request that finds out late uses the login that was already renewed", async (t) => {
  const { fake, twitch } = await setUpConnected(t);
  let slow = true;
  fake.onRequest = async (request) => {
    if (request === "GET /ws") fake.expireLogin();
    if (request === "POST /helix/eventsub/subscriptions" && slow) {
      slow = false;
      await until(() => fake.renewals === 1);
      await aMoment();
    }
  };
  const { subscriptions } = fake;
  fake.dropConnections();
  await until(() => fake.subscriptions === subscriptions + 2 && twitch.state.stage === "on");
  assert.equal(fake.renewals, 1);
});

test("losing the internet right when the login needs renewing doesn't lose the login", async (t) => {
  const { fake, twitch } = await setUpConnected(t);
  fake.expireLogin();
  fake.onRequest = (request) => {
    if (request === "POST /oauth2/token") fake.offline = true;
  };
  fake.dropConnections();
  await until(() => fake.offline && twitch.state.stage === "connecting" && twitch.state.problem);
  fake.onRequest = () => null;
  await aMoment();
  fake.offline = false;
  await until(() => twitch.state.stage === "on");
  assert.equal(fake.renewals, 1);
});

test("when Twitch ends the login the streamer is asked to connect again", async (t) => {
  const { fake, game, twitch, logIn, saved } = await setUpConnected(t);
  game.start();
  await until(() => fake.canRedeem(unlockTitle));
  const unlock = fake.redeem(unlockTitle, misty);
  await until(() => openSquares(game) === 2);

  fake.endLogin();
  await until(() => twitch.state.stage === "off");
  assert.ok(twitch.state.stage === "off" && twitch.state.problem);
  assert.equal((await saved()).login, null);
  const unnoticed = fake.redeem(unlockTitle, brock);

  await logIn(twitch);
  await until(() => unnoticed.status === "CANCELED");
  assert.equal(fake.rewards.length, 2, "it finds the rewards it already has");
  assert.equal(openSquares(game), 2, "the game goes on where it was");
  fake.say(misty, "!pikachu");
  await until(() => unlock.status === "CANCELED");
});

test("a refund that Twitch couldn't hear about waits for the next login", async (t) => {
  const { fake, game, twitch } = await setUpConnected(t);
  game.start();
  await until(() => fake.canRedeem(unlockTitle));
  const unlock = fake.redeem(unlockTitle, misty);
  await until(() => openSquares(game) === 2);
  fake.onRequest = (request) => {
    if (request === "PATCH /helix/channel_points/custom_rewards/redemptions") fake.endLogin();
  };
  game.stop();
  await until(() => twitch.state.stage === "off");
  fake.onRequest = () => null;

  void twitch.logIn();
  await until(() => twitch.state.stage === "code");
  game.start();
  await aMoment();
  fake.approveCode();
  await until(() => unlock.status === "CANCELED");
  await until(() => fake.canRedeem(unlockTitle));
});

test("the streamer can rename the rewards on Twitch", async (t) => {
  const { fake, twitch, open } = await setUpConnected(t);
  fake.reward(unlockTitle).title = "Abre um quadrado";
  fake.reward(startTitle).title = "Novo jogo";
  await twitch.close();

  const { game } = open();
  await until(() => fake.rewards.some(({ title, is_enabled }) => title === "Novo jogo" && is_enabled));
  fake.redeem("Novo jogo", misty);
  await until(() => openSquares(game) === 1);
  assert.equal(fake.rewards.length, 2);
});

test("the game finds its rewards by name when it has forgotten which ones they are", async (t) => {
  const { fake, twitch, open, saved, file } = await setUpConnected(t);
  await twitch.close();
  writeSaved(file, { ...(await saved()), rewards: {} });
  const again = open();
  await until(() => again.twitch.state.stage === "on");
  assert.equal(fake.rewards.length, 2);
});

test("the game puts back prices and options that were changed on Twitch", async (t) => {
  const { fake } = await setUpConnected(t);
  const reward = fake.reward(unlockTitle);
  reward.cost = 5;
  reward.should_redemptions_skip_request_queue = true;
  fake.dropConnections();
  await until(() => reward.cost === unlockPrice);
  assert.equal(reward.should_redemptions_skip_request_queue, false, "or refunds wouldn't work");
});

test("the game still connects when the login can't be saved", async (t) => {
  // A file is where the folder should be.
  const { fake, open, logIn, folder } = await setUp(t, {}, "blocked/twitch.json");
  await writeFile(new URL("blocked", folder), "");
  await logIn(open().twitch);
  fake.expireLogin();
  fake.dropConnections();
  await until(() => fake.renewals === 1 && fake.connections === 1);
});

test("logging out hides the rewards and makes the login useless", async (t) => {
  const { fake, game, twitch, open, saved } = await setUpConnected(t);
  const start = fake.redeem(startTitle, brock);
  await until(() => openSquares(game) === 1);
  await twitch.logOut();
  assert.deepEqual(twitch.state, { stage: "off", problem: null });
  assert.equal(start.status, "CANCELED");
  assert.ok(fake.rewards.every(({ is_enabled }) => !is_enabled));
  assert.equal(fake.loginWorks, false);
  assert.equal((await saved()).login, null);

  const again = open();
  await aMoment();
  assert.equal(again.twitch.state.stage, "off");
});

test("a login can be canceled, and doesn't touch the game that's running", async (t) => {
  const { fake, open } = await setUp(t);
  const { game, twitch } = open();
  game.start();
  void twitch.logIn();
  await until(() => twitch.state.stage === "code");
  await twitch.logOut();
  assert.deepEqual(twitch.state, { stage: "off", problem: null });
  fake.approveCode();
  await aMoment();
  assert.equal(twitch.state.stage, "off");
  assert.equal(openSquares(game), 1);
});

for (const moment of ["POST /oauth2/device", "GET /oauth2/validate"]) {
  test(`a login that's canceled during ${moment} stays canceled`, async (t) => {
    const { fake, open, saved } = await setUp(t);
    const { twitch } = open();
    let canceled = false;
    fake.onRequest = (request) => {
      if (request !== moment || canceled) return;
      canceled = true;
      void twitch.logOut();
    };
    void twitch.logIn();
    await until(() => canceled || twitch.state.stage === "code");
    if (!canceled) fake.approveCode();
    await until(() => canceled && twitch.state.stage === "off");
    await aMoment();
    assert.deepEqual(twitch.state, { stage: "off", problem: null });
    assert.equal(twitch.loggedIn, false);
    assert.equal((await saved()).login, null);
  });
}

test("a double click on the button asks for one code only", async (t) => {
  const { fake, open } = await setUp(t);
  const { twitch } = open();
  let codes = 0;
  fake.onRequest = (request) => {
    if (request === "POST /oauth2/device") codes++;
  };
  void twitch.logIn();
  void twitch.logIn();
  await until(() => twitch.state.stage === "code");
  await aMoment();
  assert.equal(codes, 1);
});

test("logging out while the login is being renewed doesn't bring it back", async (t) => {
  const { fake, open, twitch, saved } = await setUpConnected(t);
  await twitch.close();
  fake.expireLogin();
  const again = open();
  fake.onRequest = (request) => {
    if (request === "POST /oauth2/token") void again.twitch.logOut();
  };
  await until(() => again.twitch.state.stage === "off");
  await aMoment();
  assert.deepEqual(again.twitch.state, { stage: "off", problem: null });
  assert.equal(again.twitch.loggedIn, false);
  assert.equal((await saved()).login, null);
});

for (const moment of ["custom_rewards", "custom_rewards/redemptions"]) {
  test(`logging out while the game is still asking for ${moment} leaves the rewards hidden`, async (t) => {
    const { fake, twitch, open } = await setUpConnected(t);
    await twitch.close();
    const again = open();
    fake.onRequest = (request) => {
      if (request === `GET /helix/channel_points/${moment}`) void again.twitch.logOut();
    };
    await until(() => again.twitch.state.stage === "off");
    await aMoment();
    assert.deepEqual(again.twitch.state, { stage: "off", problem: null });
    assert.ok(fake.rewards.every(({ is_enabled }) => !is_enabled));
    assert.equal(fake.connections, 0);
  });
}

test("Twitch doesn't hear about fake viewers", async (t) => {
  const { fake, open, logIn } = await setUp(t);
  const { game, twitch } = open();
  game.redeemStart({ id: "a", viewer: misty, cost: startPrice });
  game.redeemUnlock({ id: "b", viewer: misty, cost: unlockPrice });
  await logIn(twitch);
  let answers = 0;
  fake.onRequest = (request) => {
    if (request === "PATCH /helix/channel_points/custom_rewards/redemptions") answers++;
  };
  game.stop();
  await until(() => fake.canRedeem(startTitle));
  await aMoment();
  assert.equal(answers, 0);
});

test("an expired code and a missing connection are explained", async (t) => {
  const { fake, open } = await setUp(t);
  const { twitch } = open();
  const problem = () => (twitch.state.stage === "off" ? twitch.state.problem : null);

  void twitch.logIn();
  await until(() => twitch.state.stage === "code");
  fake.expireCode();
  await until(problem);
  assert.match(problem()!, /expired/);

  fake.offline = true;
  void twitch.logIn();
  await until(() => problem() && !/expired/.test(problem()!));
  assert.match(problem()!, /Can't reach Twitch/);
});

test("a short interruption while waiting for the approval doesn't cancel it", async (t) => {
  const { fake, open } = await setUp(t);
  const { twitch } = open();
  void twitch.logIn();
  await until(() => twitch.state.stage === "code");
  fake.offline = true;
  await aMoment();
  fake.offline = false;
  fake.approveCode();
  await until(() => twitch.state.stage === "on");
});

test("a channel the game can't use gets an explanation", async (t) => {
  const { fake, open } = await setUp(t);
  const { twitch } = open();
  const problem = () => (twitch.state.stage === "connecting" ? twitch.state.problem : null);
  fake.hasChannelPoints = false;
  void twitch.logIn();
  await until(() => twitch.state.stage === "code");
  fake.approveCode();
  await until(problem);
  assert.match(problem()!, /doesn't have Channel Points/);

  fake.addOthersReward(unlockTitle.toUpperCase());
  fake.hasChannelPoints = true;
  await until(() => problem()?.includes(unlockTitle));
  fake.rewards = [];
  await until(() => twitch.state.stage === "on");
});

test("the game moves to another connection when Twitch asks", async (t) => {
  const { fake, game } = await setUpConnected(t);
  const { subscriptions } = fake;
  game.start();
  await until(() => fake.canRedeem(unlockTitle));
  let moves = 0;
  fake.onRequest = (request) => {
    if (request === "GET /ws") moves++;
  };
  fake.moveConnections();
  await until(() => moves === 1 && fake.connections === 1);
  fake.redeem(unlockTitle, misty);
  await until(() => openSquares(game) === 2);
  assert.equal(fake.subscriptions, subscriptions, "everything that was subscribed moved along");
});

test("a connection that went silent is replaced", async (t) => {
  const { fake, game } = await setUpConnected(t);
  const { subscriptions } = fake;
  fake.keepalive = 0.05;
  fake.dropConnections();
  await until(() => fake.subscriptions > subscriptions + 2);
  fake.keepalive = 10;
  game.start();
  await until(() => fake.canRedeem(unlockTitle) && fake.connections === 1);
});

test("a message the game doesn't understand doesn't close it", async (t) => {
  const { fake, game } = await setUpConnected(t);
  const { subscriptions } = fake;
  fake.sendNonsense();
  await until(() => fake.subscriptions === subscriptions + 2);
  game.start();
  await until(() => fake.canRedeem(unlockTitle));
  fake.redeem(unlockTitle, misty);
  await until(() => openSquares(game) === 2);
});

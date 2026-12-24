import assert from "node:assert/strict";
import { beforeEach, mock, test } from "node:test";
import { CardGuesser, type Redemption, type Saved, type Screen, type Viewer } from "../src/card-guesser.ts";
import type { Card } from "../src/cards.ts";
import { settings, type Settings } from "../src/settings.ts";

const misty: Viewer = { id: "1", name: "Misty" };
const brock: Viewer = { id: "2", name: "Brock" };

const cards: Card[] = Array.from({ length: 12 }, (_, i) => ({
  name: `Pokemon${i}`,
  file: `${i}.webp`,
  nameAlsoAt: [],
}));

let redemptions = 0;
function redemption(viewer: Viewer): Redemption {
  return { id: String(++redemptions), viewer, cost: 100 };
}

/** A game that also records which redemptions were refunded and completed. */
function setUp(options: { list?: Card[]; saved?: Saved } & Partial<Settings> = {}) {
  const { list = cards, saved = { viewersCanStart: true, scores: [] }, ...changes } = options;
  const game = new CardGuesser(list, { ...settings, ...changes }, saved);
  const refunded: string[] = [];
  const completed: string[] = [];
  game.on("refund", ({ id }) => refunded.push(id));
  game.on("complete", ({ id }) => completed.push(id));
  return { game, refunded, completed };
}

function screen<Stage extends Screen["stage"]>(game: CardGuesser, stage: Stage) {
  const current = game.state.screen;
  assert.equal(current.stage, stage);
  return current as Extract<Screen, { stage: Stage }>;
}

function answer(game: CardGuesser, list = cards) {
  const { card } = screen(game, "guessing");
  return list.find(({ file }) => card.image === `/cards/${file}`)!.name;
}

function wait(seconds: number) {
  mock.timers.tick(seconds * 1000);
}

beforeEach(() => {
  mock.timers.reset();
  mock.timers.enable({ apis: ["setTimeout", "Date"] });
});

test("a game shows its cards one by one, then the scores, then nothing", () => {
  const { game } = setUp();
  screen(game, "idle");
  game.start();

  const seen = new Set<string>();
  for (let number = 1; number <= 5; number++) {
    const { card } = screen(game, "guessing");
    assert.equal(card.number, number);
    assert.equal(card.total, 5);
    assert.equal(card.open.length, 1);
    seen.add(card.image);

    game.chat(number === 1 ? brock : misty, `!${answer(game)}`);
    screen(game, "solved");
    wait(settings.solvedSeconds);
  }
  assert.equal(seen.size, 5);

  const { scores } = screen(game, "scores");
  assert.deepEqual(scores, [
    { ...misty, points: 4, total: 4 },
    { ...brock, points: 1, total: 1 },
  ]);
  wait(settings.finalScoresSeconds);
  screen(game, "idle");
});

test("a card waits for a guess for as long as it takes", () => {
  const { game } = setUp();
  game.start();
  wait(24 * 60 * 60);
  screen(game, "guessing");
});

test("cards only come back after all the others were played", () => {
  const { game } = setUp({ list: cards.slice(0, 10) });
  const seen: string[] = [];
  for (let i = 0; i < 2; i++) {
    game.start();
    for (let number = 1; number <= 5; number++) {
      seen.push(answer(game));
      game.skip();
      wait(settings.solvedSeconds);
    }
    wait(settings.finalScoresSeconds);
  }
  assert.equal(new Set(seen).size, 10);
});

test("a list with fewer cards than a game needs makes a shorter game", () => {
  const { game } = setUp({ list: cards.slice(0, 2) });
  game.start();
  assert.equal(screen(game, "guessing").card.total, 2);
});

test("each unlock opens one more square, and the ones showing the name open last", () => {
  const { game, refunded } = setUp();
  game.start();
  for (let i = 0; i < 34; i++) game.redeemUnlock(redemption(misty));

  const { open } = screen(game, "guessing").card;
  assert.equal(new Set(open).size, 35);
  const rows = open.map((square) => Math.floor(square / 5));
  assert.deepEqual([...new Set(rows.slice(0, 25))].sort(), [1, 2, 3, 4, 5]);
  assert.deepEqual([...new Set(rows.slice(25))].sort(), [0, 6]);

  assert.equal(refunded.length, 0);
  game.redeemUnlock(redemption(misty));
  assert.equal(refunded.length, 1, "nothing left to open");
});

test("squares open in a different order every time", () => {
  const { game } = setUp({ list: cards.slice(0, 1) });
  const orders = new Set<string>();
  for (let i = 0; i < 5; i++) {
    game.start();
    for (let j = 0; j < 34; j++) game.redeemUnlock(redemption(misty));
    orders.add(screen(game, "guessing").card.open.join());
    game.stop();
  }
  assert.equal(orders.size, 5);
});

test("a card that repeats its name in the text opens those squares last too", () => {
  const { game } = setUp({ list: [{ name: "Tauros", file: "tauros.webp", nameAlsoAt: [66] }] });
  game.start();
  for (let i = 0; i < 34; i++) game.redeemUnlock(redemption(misty));
  const rows = screen(game, "guessing").card.open.map((square) => Math.floor(square / 5));
  assert.deepEqual([...new Set(rows.slice(20))].sort(), [0, 4, 6]);
});

test("squares showing the name still open last with a different grid", () => {
  const { game } = setUp({ columns: 8, rows: 11 });
  game.start();
  for (let i = 0; i < 87; i++) game.redeemUnlock(redemption(misty));
  const rows = screen(game, "guessing").card.open.map((square) => Math.floor(square / 8));
  assert.deepEqual([...new Set(rows.slice(-4 * 8))].sort((a, b) => a - b), [0, 1, 9, 10]);
});

test("a guess doesn't depend on spelling details, or on words like Mega and ex", () => {
  const right: [name: string, guess: string][] = [
    ["Pikachu", "!pikachu"],
    ["Pikachu", "!PIKACHU"],
    ["Pikachu", "! Pikachu!!"],
    ["Pikachu", "!pikachu \u{E0000}"],
    ["Mr. Mime", "!mrmime"],
    ["Mr. Mime", "!mr mime"],
    ["Farfetch’d", "!farfetch'd"],
    ["Flabébé", "!flabebe"],
    ["Nidoran♀", "!nidoran"],
    ["Gardevoir", "!mega gardevoir"],
    ["Gardevoir", "!MegaGardevoir ex"],
    ["Growlithe", "!hisuian growlithe"],
    ["Mimikyu", "!mimikyu vmax"],
    ["Mega Gardevoir", "!gardevoir"],
    ["Meganium", "!meganium"],
  ];
  for (const [name, guess] of right) {
    const { game } = setUp({ list: [{ name, file: "card.webp", nameAlsoAt: [] }] });
    game.start();
    game.chat(misty, guess);
    assert.equal(game.state.screen.stage, "solved", guess);
  }
});

test("anything else in chat is ignored", () => {
  const { game } = setUp({ list: [{ name: "Mew", file: "card.webp", nameAlsoAt: [] }] });
  game.chat(misty, "!mew");
  game.start();
  for (const message of ["mew", "!mewtwo", "!mega mewtwo ex", "!me", "!is it mew", "!mew pikachu", "!", "", "hello"]) {
    game.chat(misty, message);
    assert.equal(game.state.screen.stage, "guessing", message);
  }
});

test("only the first right guess wins", () => {
  const { game } = setUp();
  game.start();
  const guess = `!${answer(game)}`;
  game.chat(misty, guess);
  game.chat(brock, guess);
  assert.equal(screen(game, "solved").winner, "Misty");
  assert.deepEqual(game.state.scoreboard, [{ ...misty, points: 1 }]);
});

test("the winner gets back what they spent on that card, and nobody else does", () => {
  const { game, refunded, completed } = setUp();
  game.start();
  const earlier = redemption(misty);
  game.redeemUnlock(earlier);
  game.chat(brock, `!${answer(game)}`);
  assert.deepEqual([refunded, completed], [[], [earlier.id]]);
  wait(settings.solvedSeconds);

  const [first, second, other] = [redemption(misty), redemption(misty), redemption(brock)];
  for (const unlock of [first, other, second]) game.redeemUnlock(unlock);
  assert.deepEqual([refunded, completed], [[], [earlier.id]], "unlocks wait until the card is over");

  game.chat(misty, `!${answer(game)}`);
  assert.deepEqual(refunded, [first.id, second.id]);
  assert.deepEqual(completed, [earlier.id, other.id]);
});

test("an unlock is refunded when there is no card to open", () => {
  const { game, refunded } = setUp({ cardsPerGame: 1 });
  const unlock = () => game.redeemUnlock(redemption(misty));

  unlock();
  assert.equal(refunded.length, 1, "no game yet");
  game.start();
  game.chat(brock, `!${answer(game)}`);
  unlock();
  assert.equal(refunded.length, 2, "card already solved");
  wait(settings.solvedSeconds);
  screen(game, "scores");
  unlock();
  assert.equal(refunded.length, 3, "final scores");
});

test("skipping shows the answer without a winner and keeps the points spent", () => {
  const { game, refunded, completed } = setUp();
  game.start();
  const name = answer(game);
  game.redeemUnlock(redemption(misty));
  game.skip();

  const solved = screen(game, "solved");
  assert.equal(solved.name, name);
  assert.equal(solved.winner, null);
  assert.deepEqual([refunded.length, completed.length], [0, 1]);

  game.skip();
  wait(settings.solvedSeconds);
  assert.equal(screen(game, "guessing").card.number, 2, "a second click doesn't skip two cards");
});

test("stopping ends the game at once and refunds the unfinished card and the start", () => {
  const { game, refunded, completed } = setUp();
  const [start, earlier, unlock, other] = [misty, brock, misty, brock].map(redemption);
  game.redeemStart(start!);
  game.redeemUnlock(earlier!);
  game.skip();
  wait(settings.solvedSeconds);
  game.redeemUnlock(unlock!);
  game.redeemUnlock(other!);

  game.stop();
  screen(game, "idle");
  assert.deepEqual(refunded, [start!.id, unlock!.id, other!.id]);
  assert.deepEqual(completed, [earlier!.id], "the first card was already over");

  wait(settings.solvedSeconds + settings.finalScoresSeconds);
  screen(game, "idle");
});

test("stopping while a solved card shows doesn't bring the next card back", () => {
  const { game, refunded } = setUp();
  const start = redemption(misty);
  game.redeemStart(start);
  game.redeemUnlock(redemption(misty));
  game.skip();
  game.stop();
  wait(settings.solvedSeconds);
  screen(game, "idle");
  assert.deepEqual(refunded, [start.id], "points for a finished card aren't refunded");
});

test("the points for starting a game are spent once all its cards were played", () => {
  const { game, refunded, completed } = setUp({ cardsPerGame: 2 });
  const start = redemption(misty);
  game.redeemStart(start);
  for (let number = 1; number <= 2; number++) {
    game.skip();
    assert.deepEqual([refunded, completed], [[], []]);
    wait(settings.solvedSeconds);
  }
  screen(game, "scores");
  assert.deepEqual(completed, [start.id]);

  game.stop();
  assert.deepEqual(refunded, [], "stopping at the final scores is too late for a refund");
});

test("a viewer can start a game, but not a second one", () => {
  const { game, refunded, completed } = setUp();
  const [first, second] = [redemption(misty), redemption(brock)];
  game.redeemStart(first);
  screen(game, "guessing");
  game.redeemStart(second);
  assert.deepEqual([refunded, completed], [[second.id], []]);
});

test("the streamer's start button does nothing while a game is running", () => {
  const { game } = setUp();
  game.start();
  game.redeemUnlock(redemption(misty));
  const before = game.state;
  game.start();
  assert.deepEqual(game.state, before);
});

test("after a game viewers wait out the break, but the streamer doesn't", () => {
  const { game, refunded } = setUp();
  const breakSeconds = settings.breakMinutes * 60;
  game.start();
  game.stop();
  assert.equal(game.state.breakEndsAt, Date.now() + breakSeconds * 1000);

  wait(breakSeconds - 1);
  game.redeemStart(redemption(misty));
  assert.equal(refunded.length, 1);
  screen(game, "idle");

  wait(1);
  assert.equal(game.state.breakEndsAt, null);
  game.redeemStart(redemption(misty));
  assert.equal(refunded.length, 1);
  screen(game, "guessing");

  game.stop();
  game.start();
  screen(game, "guessing");
  wait(breakSeconds);
  screen(game, "guessing");
});

test("the streamer can switch off games started by viewers", () => {
  const saves: Saved[] = [];
  const { game, refunded } = setUp();
  game.on("save", (saved) => saves.push(structuredClone(saved)));
  game.allowViewerStarts(false);
  assert.equal(saves.at(-1)?.viewersCanStart, false);

  game.redeemStart(redemption(misty));
  assert.equal(refunded.length, 1);
  screen(game, "idle");

  game.allowViewerStarts(true);
  game.redeemStart(redemption(misty));
  screen(game, "guessing");
});

test("points add up across games and are saved after every win", () => {
  const saved: Saved = { viewersCanStart: true, scores: [{ ...misty, points: 7 }] };
  const saves: Saved[] = [];
  const { game } = setUp({ saved, cardsPerGame: 1 });
  game.on("save", (current) => saves.push(structuredClone(current)));

  game.start();
  game.chat({ ...misty, name: "MistyRenamed" }, `!${answer(game)}`);
  assert.deepEqual(saves.at(-1)?.scores, [{ id: "1", name: "MistyRenamed", points: 8 }]);
  wait(settings.solvedSeconds);
  assert.deepEqual(screen(game, "scores").scores, [
    { id: "1", name: "MistyRenamed", points: 1, total: 8 },
  ]);
});

test("the answer stays out of the pages until the card is over", () => {
  const { game } = setUp();
  game.start();
  const name = answer(game);
  assert.doesNotMatch(JSON.stringify(game.state), new RegExp(name));
  game.skip();
  assert.match(JSON.stringify(game.state), new RegExp(name));
});

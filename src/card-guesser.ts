import { EventEmitter } from "node:events";
import type { Card } from "./cards.ts";
import type { Settings } from "./settings.ts";

export interface Viewer {
  id: string;
  name: string;
}

/** Channel points a viewer spent on one of the game's rewards. */
export interface Redemption {
  id: string;
  viewer: Viewer;
  cost: number;
}

export interface Score extends Viewer {
  points: number;
}

/** What the game remembers between streams. */
export interface Saved {
  viewersCanStart: boolean;
  /** Highest first. */
  scores: Score[];
}

interface Events {
  /** Something the pages show has changed. */
  change: [];
  /** The viewer gets these points back. */
  refund: [Redemption];
  /** These points are spent for good. */
  complete: [Redemption];
  save: [Saved];
}

interface ShownCard {
  number: number;
  total: number;
  image: string;
  open: number[];
}

/** What viewers see. */
export type Screen =
  | { stage: "idle" }
  | { stage: "guessing"; card: ShownCard }
  | { stage: "solved"; card: ShownCard; name: string; winner: string | null }
  | { stage: "scores"; scores: (Score & { total: number })[] };

interface Round {
  number: number;
  card: Card;
  /** Every square, in the order they open. */
  squares: number[];
  opened: number;
  /** Not settled yet. That happens once the card is over, because the winner gets theirs back. */
  unlocks: Redemption[];
  over: boolean;
  winner: Viewer | null;
}

interface Game {
  cards: Card[];
  /** Null while the final scores are showing. */
  round: Round | null;
  scores: Score[];
  /** What a viewer paid to start the game, until it's settled at the final scores. */
  startedWith: Redemption | null;
}

// Where a card prints its name, in percent from the top: the title and the small print.
const nameAreas = [
  [0, 13],
  [89, 100],
] as const;

export class CardGuesser extends EventEmitter<Events> {
  #cards: Card[];
  #settings: Settings;
  #saved: Saved;
  #deck: Card[] = [];
  #game: Game | null = null;
  #breakEndsAt: number | null = null;
  #timer: NodeJS.Timeout | undefined;

  constructor(cards: Card[], settings: Settings, saved: Saved) {
    super();
    this.#cards = cards;
    this.#settings = settings;
    this.#saved = saved;
  }

  /** Everything the pages need. The answer is only included once the card is over. */
  get state() {
    const { columns, rows, unlockPrice, startPrice } = this.#settings;
    return {
      columns,
      rows,
      unlockPrice,
      startPrice,
      screen: this.#screen(),
      viewersCanStart: this.#saved.viewersCanStart,
      breakEndsAt: this.#breakEndsAt,
      scoreboard: this.#saved.scores.slice(0, 10),
    };
  }

  /** Whether a viewer can start a game right now. */
  get canStart() {
    return !this.#game && this.#breakEndsAt === null && this.#saved.viewersCanStart;
  }

  /** Whether there's a square viewers can open right now. */
  get canUnlock() {
    return this.#roundInPlay !== null;
  }

  start() {
    if (!this.#game) this.#newGame(null);
  }

  /** Shows the answer without a winner. */
  skip() {
    this.#finishCard(null);
  }

  /** Ends the game at once. What viewers spent on the unfinished card and on starting it goes back. */
  stop() {
    if (!this.#game) return;
    const { startedWith, round } = this.#game;
    this.#end();
    if (startedWith) this.emit("refund", startedWith);
    for (const unlock of round?.unlocks ?? []) this.emit("refund", unlock);
  }

  allowViewerStarts(allowed: boolean) {
    this.#saved.viewersCanStart = allowed;
    this.emit("save", this.#saved);
    this.emit("change");
  }

  redeemStart(redemption: Redemption) {
    if (this.canStart) {
      this.#newGame(redemption);
    } else {
      this.emit("refund", redemption);
    }
  }

  redeemUnlock(redemption: Redemption) {
    const round = this.#roundInPlay;
    if (!round) {
      this.emit("refund", redemption);
      return;
    }
    round.opened++;
    round.unlocks.push(redemption);
    this.emit("change");
  }

  chat(viewer: Viewer, message: string) {
    const answer = this.#game?.round?.card.name;
    if (answer && message.startsWith("!") && simplify(message) === simplify(answer)) {
      this.#finishCard(viewer);
    }
  }

  /** The card on screen, as long as it has squares left to open. */
  get #roundInPlay() {
    const round = this.#game?.round;
    return round && !round.over && round.opened < round.squares.length ? round : null;
  }

  #screen(): Screen {
    if (!this.#game) return { stage: "idle" };
    const { round, cards, scores } = this.#game;
    if (!round) {
      return {
        stage: "scores",
        scores: scores.map((score) => ({
          ...score,
          total: this.#saved.scores.find(({ id }) => id === score.id)?.points ?? score.points,
        })),
      };
    }
    const card = {
      number: round.number,
      total: cards.length,
      image: `/cards/${round.card.file}`,
      open: round.squares.slice(0, round.opened),
    };
    if (!round.over) return { stage: "guessing", card };
    return { stage: "solved", card, name: round.card.name, winner: round.winner?.name ?? null };
  }

  #newGame(startedWith: Redemption | null) {
    clearTimeout(this.#timer);
    this.#breakEndsAt = null;
    this.#game = { cards: this.#deal(), round: null, scores: [], startedWith };
    this.#showCard(this.#game, 1);
  }

  /** Deals from one shuffled deck, so a card only comes back once all the others were played. */
  #deal() {
    const count = Math.min(this.#settings.cardsPerGame, this.#cards.length);
    if (this.#deck.length < count) this.#deck = shuffle(this.#cards);
    return this.#deck.splice(0, count);
  }

  #showCard(game: Game, number: number) {
    const card = game.cards[number - 1];
    if (card) {
      const squares = this.#openingOrder(card);
      game.round = { number, card, squares, opened: 1, unlocks: [], over: false, winner: null };
    } else {
      game.round = null;
      this.#wait(this.#settings.finalScoresSeconds, () => this.#end());
      if (game.startedWith) this.emit("complete", game.startedWith);
      game.startedWith = null;
    }
    this.emit("change");
  }

  /** A random order, except that squares where the name can be read come last. */
  #openingOrder(card: Card) {
    const { columns, rows } = this.#settings;
    const areas = [...nameAreas, ...card.nameAlsoAt.map((height) => [height, height] as const)];
    const early: number[] = [];
    const late: number[] = [];
    for (let square = 0; square < columns * rows; square++) {
      const row = Math.floor(square / columns);
      const top = (row / rows) * 100;
      const bottom = ((row + 1) / rows) * 100;
      const showsName = areas.some(([from, to]) => top <= to && bottom > from);
      (showsName ? late : early).push(square);
    }
    return [...shuffle(early), ...shuffle(late)];
  }

  #finishCard(winner: Viewer | null) {
    const game = this.#game;
    if (!game?.round || game.round.over) return;
    const { round } = game;
    round.over = true;
    round.winner = winner;
    this.#wait(this.#settings.solvedSeconds, () => this.#showCard(game, round.number + 1));

    for (const unlock of round.unlocks.splice(0)) {
      this.emit(unlock.viewer.id === winner?.id ? "refund" : "complete", unlock);
    }
    if (winner) {
      addPoint(game.scores, winner);
      addPoint(this.#saved.scores, winner);
      this.emit("save", this.#saved);
    }
    this.emit("change");
  }

  #end() {
    this.#game = null;
    this.#breakEndsAt = Date.now() + this.#settings.breakMinutes * 60_000;
    this.#wait(this.#settings.breakMinutes * 60, () => {
      this.#breakEndsAt = null;
      this.emit("change");
    });
    this.emit("change");
  }

  /** Only one thing is ever waiting to happen, so each wait replaces the one before. */
  #wait(seconds: number, then: () => void) {
    clearTimeout(this.#timer);
    this.#timer = setTimeout(then, seconds * 1000);
  }
}

/** Makes "Mr. Mime", "mr mime" and "!MRMIME" the same, and "Mega Gardevoir ex" the same as "Gardevoir". */
function simplify(text: string) {
  return text
    .normalize("NFD")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, "")
    .replace(/^(mega|alolan|galarian|hisuian|paldean)|(ex|gx|v|vmax|vstar)$/g, "");
}

function addPoint(scores: Score[], viewer: Viewer) {
  const score = scores.find(({ id }) => id === viewer.id);
  if (score) {
    score.name = viewer.name;
    score.points++;
  } else {
    scores.push({ ...viewer, points: 1 });
  }
  scores.sort((a, b) => b.points - a.points);
}

function shuffle<T>(items: T[]): T[] {
  return items
    .map((item) => ({ item, order: Math.random() }))
    .sort((a, b) => a.order - b.order)
    .map(({ item }) => item);
}

# twitch-pokemon-guesser

A Twitch chat game: viewers spend channel points to uncover Pokémon cards, and the first to type the name in chat wins.

**Status:** the first mode, Card Guesser, can be played from start to finish on a test page. It isn't connected to Twitch yet. [ROADMAP.md](ROADMAP.md) has the steps left until the first live game.

## Card Guesser

- A game is 5 cards, one at a time. Each starts black, with one of its 35 squares open.
- 100 channel points open one more square at random. The top and bottom rows open last, because that's where cards print the name.
- The first viewer to type the name in chat, such as `!pikachu`, wins 1 point on the scoreboard and gets back the channel points they spent on that card. Capitals, spaces and punctuation don't matter.
- There's no time limit. The streamer can skip a card, which refunds nobody, or stop the game, which refunds what viewers spent on the unfinished card and on starting the game.
- The streamer can start a game any time. Viewers can start one for 1,000 points if none is running and the last one ended at least 10 minutes ago. The streamer can switch that off.
- Channel points spent too late, or when a game can't start, are refunded.

## Run it

You need Node 26 or newer and pnpm.

```bash
pnpm install
pnpm dev
```

The first start downloads the card pictures. After that there are three pages:

| Page | What it's for |
| --- | --- |
| <http://localhost:3000> | The streamer's control page |
| <http://localhost:3000/overlay> | What viewers see. Add it to OBS as a Browser Source of 600 × 1000 |
| <http://localhost:3000/test> | Playing as fake viewers, next to the other two pages |

Set `PORT` to use a port other than 3000.

The pictures and the scoreboard are kept in `saved/`, which git ignores. Delete `saved/game.json` to clear the scoreboard.

## Change it

Prices, waiting times, the number of cards and the number of squares are in [src/settings.ts](src/settings.ts).

The cards are in [data/cards.json](data/cards.json). Each line has the right answer and a link to a picture:

```json
{ "name": "Pikachu", "image": "https://assets.tcgdex.net/en/sv/sv03.5/173/high.webp" }
```

To look up a Pokémon's full-art cards, open <https://api.tcgdex.net/v2/en/cards?name=pikachu&rarity=illustration> with its name in the address, and add `/high.webp` to the `image` you find there. Links to pictures on other websites work too.

A few cards also mention the name in their attack text. For those, add how far down the card it is, in percent, and the squares there open last as well: `"nameAlsoAt": [66]`.

Restart the game after changing the list.

## Check it

```bash
pnpm test
pnpm typecheck
```

GitHub runs both on Windows after every push, because the streaming PC runs Windows.

## Layout

- `src/card-guesser.ts` has the rules. It knows nothing about Twitch or web pages.
- `src/cards.ts` reads the card list and downloads missing pictures.
- `src/saved.ts` keeps the scoreboard between streams.
- `src/server.ts` serves the pages, passes clicks to the game and pushes every change to the open pages.
- `src/main.ts` starts everything.
- `public/` has the three pages.

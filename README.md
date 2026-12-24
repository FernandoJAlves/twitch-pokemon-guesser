# twitch-pokemon-guesser

A Twitch chat game: viewers spend channel points to uncover Pokémon cards, and the first to type the name in chat wins.

**Status:** the first mode, Card Guesser, is playable from start to finish, with channel points and chat on Twitch. It has been tested with real points on the streamer's channel. [ROADMAP.md](ROADMAP.md) has the steps left until the first live game.

## Card Guesser

- A game is 5 cards, one at a time. Each starts black, with one of its 35 squares open.
- 100 channel points open one more square at random. The top and bottom rows open last, because that's where cards print the name.
- The first viewer to type the name in chat, such as `!pikachu`, wins 1 point on the scoreboard and gets back the channel points they spent on that card. Capitals, spaces and punctuation don't matter, and neither do words that some cards add to the name: `!mega gardevoir ex` is as good as `!gardevoir`.
- There's no time limit. The streamer can skip a card, which refunds nobody, or stop the game, which refunds what viewers spent on the unfinished card and on starting the game.
- The streamer can start a game any time. Viewers can start one for 1,000 points if none is running and the last one ended at least 10 minutes ago. The streamer can switch that off.
- Channel points spent too late, or when a game can't start, are refunded.

## Run it

You need Node 26 or newer and pnpm.

```bash
pnpm install
pnpm dev
```

The first start downloads the card pictures. After that there are four pages:

| Page | What it's for |
| --- | --- |
| <http://localhost:9000> | The streamer's control page |
| <http://localhost:9000/cards> | All cards that can come up, with their pictures. The control page links to it |
| <http://localhost:9000/overlay> | What viewers see. Add it to OBS as a Browser Source of 600 × 1000 |
| <http://localhost:9000/test> | Playing as fake viewers, next to the overlay and the control page |

Set `PORT` to use a port other than 9000. pnpm is only needed for development: `node src/main.ts` starts the game without installing any packages.

The pictures and the scoreboard are kept in `saved/`, which git ignores. Delete `saved/game.json` to clear the scoreboard.

## Connect Twitch

The channel needs Channel Points, which Twitch gives to Affiliates and Partners.

1. On the control page, choose **Connect Twitch**. A link and a code appear.
2. Open the link with the channel's account and approve the code. This works on any device, for 30 minutes.

The game asks for two permissions: managing Channel Points rewards and reading chat. It then adds two rewards to the channel, "Open a square" and "Start a Card Guesser game". You can rename them and change their icons on Twitch. Their prices come from the settings, so a price changed on Twitch doesn't last.

From then on, the game connects by itself whenever it opens:

- Each reward is paused while it can't be used, and hidden while the game is closed.
- Close the game with Ctrl+C or by closing its window, and points that are in play go back to the viewers. If it's cut off instead, they go back the next time it opens.
- After a dropped connection, the game reconnects by itself and catches up on what viewers redeemed. Guesses made in the meantime are lost.
- The test page's fake viewers are switched off.

Only run one copy of the game per channel, because two would both answer the same redemptions.

The login is kept in `.twitch-pokemon-guesser` in your home folder, not in the project. It ends when you log out on the control page, or after 30 days without use.

## Change it

Prices, waiting times, the number of cards and the number of squares are in [src/settings.ts](src/settings.ts).

The cards are in [data/cards.json](data/cards.json): the full arts from the streamer's collection. Each line has the Pokémon's plain name, without words like Mega or ex, and a link to a picture:

```json
{ "name": "Pikachu", "image": "https://assets.tcgdex.net/en/sv/svp/088/high.webp" }
```

Where the streamer owns a Japanese or Chinese card, the list has the English one with the same artwork. That way everyone can read the name once all squares are open.

To look up a Pokémon's full-art cards, open <https://api.tcgdex.net/v2/en/cards?name=pikachu&rarity=illustration> with its name in the address, and add `/high.webp` to the `image` you find there. Links to pictures on other websites work too.

A few cards also mention the name in their attack text. For those, add how far down the card it is, in percent, and the squares there open last as well: `"nameAlsoAt": [66]`.

Restart the game after changing the list, then look at the new cards on <http://localhost:9000/cards>. A link can work and still show the wrong picture: some websites answer with the back of a card when they don't have the one you asked for.

## Check it

```bash
pnpm test
pnpm typecheck
```

The tests need no Twitch account and no internet, because they play against a stand-in for Twitch. GitHub runs both commands on Windows after every push, because the streaming PC runs Windows.

## Layout

- `src/card-guesser.ts` has the rules. It knows nothing about Twitch or web pages.
- `src/cards.ts` reads the card list and downloads missing pictures.
- `src/twitch.ts` connects the game to a Twitch channel: the login, the two rewards, the refunds and the chat.
- `src/twitch-api.ts` has the requests to Twitch, and `src/twitch-events.ts` receives its live events.
- `src/saved.ts` keeps the scoreboard and the login between streams.
- `src/server.ts` serves the pages, passes clicks to the game and pushes every change to the open pages.
- `src/main.ts` starts everything.
- `public/` has the four pages.
- `test/fake-twitch.ts` is the stand-in for Twitch.

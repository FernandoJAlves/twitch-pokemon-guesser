# twitch-pokemon-guesser

A Twitch chat game: viewers spend channel points on clues and guess the Pokémon in chat.

**Status:** project skeleton. There are no game rules yet, and it isn't connected to Twitch.

## Run it

You need Node 26 or newer and pnpm.

```bash
pnpm install
pnpm dev
```

Open <http://localhost:3000> and click **Redeem**. The overlay preview on that page shows the redemption.

To show the overlay on stream, add <http://localhost:3000/overlay> to OBS as a Browser Source.

Set `PORT` to use a port other than 3000.

## Check it

```bash
pnpm test
pnpm typecheck
```

GitHub runs both on Windows after every push, because the streaming PC runs Windows.

## Layout

- `src/server.ts` serves the pages and pushes each redemption to every open overlay.
- `public/overlay.html` is what viewers see on stream.
- `public/dev.html` sends fake redemptions, so the game can be tried without Twitch.

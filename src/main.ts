import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { CardGuesser } from "./card-guesser.ts";
import { loadCards } from "./cards.ts";
import { loadSaved, writeSaved } from "./saved.ts";
import { createGameServer } from "./server.ts";
import { settings } from "./settings.ts";
import { Twitch } from "./twitch.ts";

const port = Number(process.env.PORT ?? 9000);
const pictures = new URL("../saved/pictures/", import.meta.url);
const savedFile = new URL("../saved/game.json", import.meta.url);
// Not in the project, so that copying the project to another computer doesn't copy the login.
const twitchFile = pathToFileURL(join(homedir(), ".twitch-pokemon-guesser", "twitch.json"));

const cards = await loadCards(new URL("../data/cards.json", import.meta.url), pictures);
if (cards.length === 0) throw new Error("There are no cards to play with.");

const game = new CardGuesser(cards, settings, loadSaved(savedFile, { viewersCanStart: true, scores: [] }));
game.on("save", (saved) => {
  try {
    writeSaved(savedFile, saved);
  } catch (error) {
    // Don't stop the game over this: the next win saves these scores too.
    console.error("The scores couldn't be saved:", error);
  }
});

const twitch = new Twitch(game, settings, twitchFile);

createGameServer(game, twitch, cards, pictures).listen(port, "127.0.0.1", () => {
  console.log(`Ready with ${cards.length} cards.`);
  console.log(`Control page:    http://localhost:${port}`);
  console.log(`Overlay for OBS: http://localhost:${port}/overlay`);
  console.log(`Test page:       http://localhost:${port}/test`);
  // Not any earlier, because a second copy of the game stops here and would use up the first one's login.
  void twitch.connect();
});

// Ctrl+C, or closing the window it runs in.
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
  process.on(signal, async () => {
    await twitch.close();
    process.exit();
  });
}

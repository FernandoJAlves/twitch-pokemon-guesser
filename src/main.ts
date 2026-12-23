import { CardGuesser } from "./card-guesser.ts";
import { loadCards } from "./cards.ts";
import { loadSaved, writeSaved } from "./saved.ts";
import { createGameServer } from "./server.ts";
import { settings } from "./settings.ts";

const port = Number(process.env.PORT ?? 9000);
const pictures = new URL("../saved/pictures/", import.meta.url);
const savedFile = new URL("../saved/game.json", import.meta.url);

const cards = await loadCards(new URL("../data/cards.json", import.meta.url), pictures);
if (cards.length === 0) throw new Error("There are no cards to play with.");

const game = new CardGuesser(cards, settings, loadSaved(savedFile));
game.on("save", (saved) => {
  try {
    writeSaved(savedFile, saved);
  } catch (error) {
    // Don't stop the game over this: the next win saves these scores too.
    console.error("The scores couldn't be saved:", error);
  }
});

createGameServer(game, pictures).listen(port, "127.0.0.1", () => {
  console.log(`Ready with ${cards.length} cards.`);
  console.log(`Control page:    http://localhost:${port}`);
  console.log(`Overlay for OBS: http://localhost:${port}/overlay`);
  console.log(`Test page:       http://localhost:${port}/test`);
});

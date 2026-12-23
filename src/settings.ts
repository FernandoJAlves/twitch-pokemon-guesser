export const settings = {
  cardsPerGame: 5,

  // The grid of squares that covers each card.
  columns: 5,
  rows: 7,

  // Prices in channel points.
  unlockPrice: 100,
  startPrice: 1000,

  // What the game calls its two rewards when it creates them. To rename them later, use the Creator Dashboard.
  unlockTitle: "Open a square",
  startTitle: "Start a Card Guesser game",

  // How long the solved card and the final scores stay on screen.
  solvedSeconds: 10,
  finalScoresSeconds: 15,

  // How long viewers wait after a game before they can start another. The streamer never waits.
  breakMinutes: 10,

  // Tells Twitch which app this is. It isn't a secret.
  twitchClientId: "fgl7m4r3afmmd7c4pgz2x1cbtfuo0h",
};

export type Settings = typeof settings;

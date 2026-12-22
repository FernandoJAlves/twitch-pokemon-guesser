export const settings = {
  cardsPerGame: 5,

  // The grid of squares that covers each card.
  columns: 5,
  rows: 7,

  // Prices in channel points.
  unlockPrice: 100,
  startPrice: 1000,

  // How long the solved card and the final scores stay on screen.
  solvedSeconds: 10,
  finalScoresSeconds: 15,

  // How long viewers wait after a game before they can start another. The streamer never waits.
  breakMinutes: 10,
};

export type Settings = typeof settings;

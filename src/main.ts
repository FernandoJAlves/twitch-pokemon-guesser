import { createGameServer } from "./server.ts";

const port = Number(process.env.PORT ?? 3000);

createGameServer().listen(port, "127.0.0.1", () => {
  console.log(`Fake redemptions: http://localhost:${port}`);
  console.log(`Overlay for OBS:  http://localhost:${port}/overlay`);
});

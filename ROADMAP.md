# Roadmap

What's left until the first Card Guesser game on a live stream. Every stage ends with a check; make sure it passes before moving on.

**Done so far:** the rules, a list of 50 full-art cards, the overlay, the control page, a test page with fake viewers, a scoreboard that survives restarts, and tests that run on Windows after every push. The [README](README.md) has the rules and how to run it.

Any time before going live:

- [ ] Play a few games on the test page together, and decide whether 35 squares, 100 points and the waiting times feel right.
- [ ] Replace the cards in `data/cards.json` with full arts she knows.
- [ ] Agree on the overlay's look, and on its place and size in the stream layout.

## 1. Set up Twitch

*You and the streamer. Start now, because Channel Points can take a while to switch on.*

- [ ] Streamer: check that Channel Points are on, in the Creator Dashboard under Viewer Rewards. If they aren't available, finish Monetization → Setup first. It asks for a legal name and an agreement.
- [ ] You: turn on [two-factor authentication](https://www.twitch.tv/settings/security) for your Twitch account. Twitch requires it to register an app.
- [ ] You: register an app in the [developer console](https://dev.twitch.tv/console). Set the client type to Public and the redirect URL to `http://localhost:3000`, then note the Client ID. It isn't a secret.
- [ ] You: install Twitch's test tool with `brew install twitchdev/twitch/twitch-cli`.
- [ ] Optional: finish the same monetization setup on your own account, so you have a test channel.

**Done when** the points icon shows under the streamer's chat and you have a Client ID.

## 2. Connect Twitch

*Code. Needs the Client ID from stage 1.*

- [ ] Add [Twurple](https://twurple.js.org), which handles the login, the rewards and the live connection.
- [ ] Log in with a code that the streamer approves on Twitch. Ask for two permissions only: manage rewards (`channel:manage:redemptions`) and read chat (`user:read:chat`).
- [ ] Save the login outside the project folder, and save it again after every renewal. Access lasts 4 hours, each renewal token works only once, and after 30 days without use the streamer has to log in again.
- [ ] Have the game create its two rewards, one to unlock a square and one to start a game. Twitch only lets the app that created a reward refund it, and only while the redemption is still waiting in the reward queue, so the rewards must not skip that queue.
- [ ] Pass redemptions and chat messages on to the game, which already accepts both from the test page.
- [ ] When the game refunds or completes a redemption, tell Twitch.
- [ ] Pause each reward while it can't be used, so viewers rarely need a refund.
- [ ] After a dropped connection, reconnect and handle the redemptions still waiting. Twitch doesn't resend missed events.
- [ ] When the game opens, refund redemptions left over from a game that was cut off.
- [ ] Show on the control page whether Twitch is connected.
- [ ] Switch off the test page's fake viewers while the game is connected to the real Twitch.

**Done when** redemptions sent by Twitch's test tool open squares. Twurple connects to the tool's local server when `TWURPLE_MOCK_API_PORT` is set. The tool can't send chat messages, so guesses are first tried on a real channel.

## 3. Test on a real channel

*You, then the streamer*

- [ ] Log in with the test channel and check that both rewards appear there.
- [ ] Redeem them as the channel owner; the game is notified of those redemptions too. Try it while the channel is offline first. It isn't confirmed that Twitch allows that, so you may have to go live briefly.
- [ ] Check the main paths: a redemption opens a square, a guess in chat wins, the winner gets their points back, a late redemption is refunded, and stopping a game returns the points for starting it.
- [ ] Turn the Wi-Fi off and on during a card. The game should recover by itself.
- [ ] Leave the game running for more than 4 hours, so the login has to renew itself.

**Done when** all of this works on the streamer's channel too.

## 4. Install it on the streaming PC

*You and the streamer*

- [ ] Install Node 26 or newer, then pnpm with `npm install --global pnpm`.
- [ ] Copy the project over without `node_modules`, then run `pnpm install --prod` in it. The repository is private, so cloning it there needs a GitHub login with access.
- [ ] Add a `start.cmd` that starts the game and opens the control page, so nobody needs a terminal.
- [ ] Start the game once with internet access, so it downloads the card pictures.
- [ ] Add `http://localhost:3000/overlay` to OBS as a Browser Source of 600 × 1000.
- [ ] Check what the overlay does when OBS opens before the game. It may need a refresh, so agree on which one to open first.
- [ ] Log in with the streamer's Twitch account.
- [ ] Write the update steps in the README.

**Done when** the streamer can open the game, play it and close it alone.

## 5. Rehearse and go live

*Everyone*

- [ ] Rehearse with two or three friends: one unlocks squares, one guesses, and one tries to break it.
- [ ] Agree on a way out if something fails: Stop game on the control page, or hide the overlay in OBS and reject the waiting redemptions in Twitch's reward queue, which returns the points.
- [ ] Explain the game to the moderators.
- [ ] Play one game on a normal stream.
- [ ] Adjust the prices, the number of squares and the card list based on how it went.

**Done when** chat has finished a whole game on a live stream.

## Ideas for later

- The other game modes
- Showing who unlocked each square
- Showing the scoreboard on stream between games
- Posting the winner in chat as well, which needs one more Twitch permission
- Chat commands so moderators can start and skip
- Running the game on a different computer from OBS, which means accepting connections from the network and protecting the control page

## References

- [Channel Points guide for creators](https://help.twitch.tv/s/article/channel-points-guide?language=en_US) and [monetization setup](https://help.twitch.tv/s/article/streamer-benefits?language=en_US)
- [Channel Points acceptable use policy](https://legal.twitch.com/legal/channel-points-acceptable-use-policy)
- [Channel Points API](https://dev.twitch.tv/docs/api/reference/channel-points/) and [redemption events](https://dev.twitch.tv/docs/eventsub/reference/channel-points/)
- [Logging in with a device code](https://dev.twitch.tv/docs/authentication/getting-tokens-oauth/#device-code-grant-flow)
- [Twitch's test tool](https://dev.twitch.tv/docs/cli/websocket-event-command/)

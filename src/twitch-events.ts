interface Handlers {
  /** Twitch hangs up unless something is subscribed to the session within 10 seconds. */
  onSession: (id: string) => Promise<void>;
  onEvent: (type: string, event: any) => void;
}

/**
 * Receives Twitch's live events. This computer opens the connection, so nothing on it has to be
 * reachable from the internet. Never finishes: it fails when the connection is lost.
 */
export function listen(address: string, signal: AbortSignal, { onSession, onEvent }: Handlers): Promise<never> {
  const { promise, reject } = Promise.withResolvers<never>();
  let current: WebSocket | undefined;
  let silence: NodeJS.Timeout | undefined;
  // When there's nothing to report, Twitch still says so once in this many seconds.
  let keepalive = 10;

  const expectMessage = () => {
    clearTimeout(silence);
    silence = setTimeout(() => reject(new Error("Twitch went silent")), keepalive * 1500);
  };

  const receive = (socket: WebSocket, message: string) => {
    const { metadata, payload } = JSON.parse(message);
    switch (metadata.message_type) {
      case "session_welcome":
        keepalive = payload.session.keepalive_timeout_seconds;
        if (socket === current) {
          onSession(payload.session.id).catch(reject);
        } else {
          // Twitch asked to move here, and everything that was subscribed has moved along.
          const old = current;
          current = socket;
          old?.close();
        }
        break;
      case "session_reconnect":
        open(payload.session.reconnect_url);
        break;
      case "notification":
        onEvent(metadata.subscription_type, payload.event);
        break;
      case "revocation":
        reject(new Error(`Twitch stopped sending events (${payload.subscription.status})`));
    }
    expectMessage();
  };

  const open = (url: string) => {
    const socket = new WebSocket(url);
    current ??= socket;
    signal.addEventListener("abort", () => socket.close());
    const onClose = ({ code }: CloseEvent) => {
      if (socket === current) reject(new Error(`Twitch closed the live connection (${code})`));
    };
    const onMessage = ({ data }: MessageEvent) => {
      try {
        receive(socket, data);
      } catch (error) {
        // Left alone, an error in here would close the whole game.
        reject(error);
      }
    };
    socket.addEventListener("close", onClose, { signal });
    socket.addEventListener("message", onMessage, { signal });
  };

  signal.addEventListener("abort", () => {
    clearTimeout(silence);
    reject(signal.reason);
  });
  open(address);
  expectMessage();
  return promise;
}
